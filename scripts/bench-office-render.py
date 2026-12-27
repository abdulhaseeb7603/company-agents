"""Run on an exported office with a staffed Growth desk. Needs Python Playwright.
Usage: python scripts/bench-office-render.py <export.html> [--chromium /path/to/chromium]
No application sources, data or shaders are changed. The animation clock is
stepped for repeatable paths. Durations include a one-pixel GPU readback.
"""
import argparse
import json
import statistics
from pathlib import Path
from playwright.sync_api import sync_playwright

probe = """
const nativeNow=performance.now.bind(performance);
let now=100, redraw, budget={calls:0,triangles:0};
performance.now=()=>now;
const nativeFrame=window.requestAnimationFrame.bind(window);
window.requestAnimationFrame=fn=>{
  if(fn.name!=='animate')return nativeFrame(fn);
  redraw=fn;return 1;
};
let make;
Object.defineProperty(window,'makeStudio',{get:()=>make,set:fn=>{
  make=(...args)=>window.officeAPI=fn(...args)
}});
for(const ctor of [WebGL2RenderingContext,WebGLRenderingContext]){
  for(const method of ['drawElements','drawArrays','drawArraysInstanced','drawElementsInstanced']){
    const fn=ctor.prototype[method];
    if(!fn) continue;
    ctor.prototype[method]=function(...args){
      ++budget.calls;
      if(args[0]===this.TRIANGLES)
        budget.triangles+=args[method.includes('Elements')?1:2]*(method.endsWith('Instanced')?args.at(-1):1)/3;
      return fn.apply(this,args)
    };
  }
}
window.frame=dt=>{
 const canvas=document.querySelector('#space canvas'),gl=canvas.getContext('webgl2')||canvas.getContext('webgl');
 const pixel=new Uint8Array(4);
 budget={calls:0,triangles:0};
 now+=dt;
 const start=nativeNow();
 redraw(now);
 gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
 return {...budget,ms:nativeNow()-start,pixels:canvas.width*canvas.height};
};
"""
parser=argparse.ArgumentParser()
parser.add_argument('file',type=Path)
parser.add_argument('--chromium')
parser.add_argument('--count',type=int,default=12)
parser.add_argument('--swiftshader', action='store_true')
args=parser.parse_args()
with sync_playwright() as pw:
    flags=['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader','--no-zygote','--single-process'] if args.swiftshader else []
    browser=pw.chromium.launch(executable_path=args.chromium,args=flags)
    page=browser.new_page(viewport={'width':1280,'height':720})
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)[:160]))
    page.add_init_script(probe)
    page.goto(args.file.resolve().as_uri())
    page.wait_for_function('!!window.officeAPI',timeout=20000)
    page.wait_for_timeout(900)
    page.evaluate('frame(140)')
    for label,setup in [
        ('overview','officeAPI.setWalk(false)'),
        ('corridor','officeAPI.setWalk(true,"hall")'),
        ('desk','officeAPI.setWalk(true,"growth")'),
    ]:
        page.evaluate(setup)
        page.wait_for_timeout(250)
        page.evaluate("frame(120)")
        page.evaluate("frame(120)")
        def step():
            if label=='overview':
                page.evaluate("officeAPI.magnify(1.002)")
            else:
                page.evaluate('officeAPI.press("KeyW",true)')
            return page.evaluate('frame(1000/60)')
        for _ in range(3): step()
        samples=[step() for _ in range(args.count)]
        page.evaluate('officeAPI.stop()')
        assert min(f['calls'] for f in samples)>0, "a requested movement frame was skipped"
        print(json.dumps(dict(view=label,**{k:round(statistics.median(f[k] for f in samples),2) for k in samples[0]})),flush=True)
    assert not errors,errors
    browser.close()
