"""Compare the directory, history and saved timeline against an earlier git revision.

Run from a checkout with Python Playwright and Chromium installed.
python scripts/bench-office-ui.py --base 3cfcda0 [--chromium /path/to/chromium]
This uses synthetic data and the real DOM in the office's no-WebGL fallback.
It measures input handling through layout, not GPU drawing, API calls or paint.
"""
import argparse
import json
import re
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright


root = Path(__file__).resolve().parents[1]
fixture = """
n => {
  const stamp = offset => new Date(Date.UTC(2026,0,1)+1000*offset).toISOString();
  const array = (size, fn) => Array.from({length:size},(_,i)=>fn(i));
  const agents = array(n, i=>({name:'Colleague '+i,slug:'desk-'+i,status:'idle',
                                manager:i>0?'desk-0':undefined}));
  const projects = array(100, i=>({name:'Project '+i,id:'project-'+i}));
  const jobs = array(n, i=>({slug:agents[i].slug, id:'job-'+i, text:'Review sample '+i, at:stamp(i),
                             action:'assign', status:'done',projectId:projects[i%100].id, taskId:'task-'+i}));
  const tasks = jobs.slice(-100).map((j,i)=>({
    slug:j.slug, id:j.taskId, projectId:j.projectId, title:j.text, code:'OFF-'+i, status:'done',
    created:j.at,updated:stamp(n+i),finished:stamp(n+i),comments:[{body:'Report '+i,at:stamp(n+i)}],
    version:'v1'
  }));
  const approvals = tasks.map(t=>({taskId:t.id,version:t.version,at:t.finished,decision:'approved'}));
  window.OFFICE_RUN = {agents,projects,tasks,history:{jobs,approvals},at:stamp(n+600),
                       company:'Benchmark',board:true,drafts:[],warnings:[]};
}
"""
measure = """
() => {
  const el = s=>document.querySelector(s);
  const layout = ()=>el('#inspector').scrollHeight;
  const click = s=>()=>{el(s).click();layout()};
  const median = (fn,n=9) => {
    fn();
    const samples = [];
    for(let i=0;i<n;i++){
      const start=performance.now();
      fn();
      samples.push(performance.now()-start);
    }
    return samples.sort((a,b)=>a-b)[Math.floor(n/2)];
  };
  const activity_ms = median(click('#activity'));
  const initial_activity_cards = document.querySelectorAll('#inspector .job').length;
  const rooms_ms = median(click('#rooms'));
  const tasks_ms = median(click('[data-tab=log]'));
  const field = el('#find');
  const search = val=>{field.value=val;field.dispatchEvent(new Event('input',{bubbles:true}));layout()};
  const filter_ms = median(()=>{search('Report 99');search('')});
  click('[data-tab=team]')();
  const scrub=el('#scrub');
  const seek = v=>{scrub.value=v;scrub.dispatchEvent(new Event('input',{bubbles:true}))};
  // All 20 positions are between the last decision and the end of this run.
  const replay_20_ticks_ms = median(()=>{for(let i=920;i<940;i++)seek(i);layout()});
  return {activity_ms,initial_activity_cards,rooms_ms,tasks_ms,filter_ms,replay_20_ticks_ms};
}
"""


def exercise(context, revision, count):
    def asset(name):
        path = 'office/' + name
        if revision:
            return subprocess.check_output(['git', 'show', revision + ':' + path], cwd=root, text=True)
        return (root / path).read_text()

    page = context.new_page()

    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    html = re.sub(r'<script src="[^"]+"></script>', '', asset('index.html'))
    page.set_content(html.replace('<link rel="stylesheet" href="style.css">', '<style>'+asset('style.css')+'</style>'))
    page.evaluate(fixture, count)
    for script in ('controls.js', 'app.js'):
        page.add_script_tag(content=asset(script))
    assert not errors, errors
    assert page.locator('#space button').count() == 5
    result = page.evaluate(measure)
    assert not errors, errors
    assert page.locator('#jobs').inner_text() == '100'
    if not revision:
        assert result['initial_activity_cards'] < 100
        # Last desk and its approval must remain accessible after filtering and seeking.
        page.locator('#find').fill('desk-'+str(count-1))
        page.locator('#results [data-seat]').click()
        assert int(page.locator('#number').inner_text()) == (count+4)//5
        page.locator('#inspector [data-task]').first.click()
        assert page.locator('.decision').inner_text().lower().startswith('approved')
        page.locator('#activity').click()
        page.locator('button[data-more=activity]').click()
        assert page.locator('#inspector .job').count() == 2*result['initial_activity_cards']
        assert not errors, errors
    page.close()
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', default='3cfcda0')
    parser.add_argument('--chromium')
    parser.add_argument('--agents', type=int, default=500, choices=range(100,1001), metavar='100..1000')
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium, args=['--disable-webgl','--no-zygote','--single-process'])
        print(json.dumps({'chromium':browser.version,'agents':args.agents,'base':args.base}),flush=True)
        context = browser.new_context(viewport={'width':1280,'height':720}, reduced_motion='reduce', offline=True)
        for revision in (args.base,None):
            print(json.dumps({revision or 'working_tree':exercise(context,revision,args.agents)}),flush=True)
        browser.close()
