import { z } from "zod";

// Numeric five-field schedules accepted by our examples and the setup wizard.
function schedule(value: string): boolean {
  const bounds = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7],
  ];
  const fields = value.trim().split(/\s+/);
  return (
    fields.length === bounds.length &&
    fields.every((field, i) => {
      const [min, max] = bounds[i];
      return field.split(",").every((item) => {
        const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(item);
        if (!match || (match[3] && Number(match[3]) === 0)) return false;
        if (match[1] === "*") return !match[2];
        const start = Number(match[1]),
          end = Number(match[2] ?? match[1]);
        return min <= start && start <= end && end <= max;
      });
    })
  );
}

export const AgentDefSchema = z.object({
  slug: z.string().regex(/^(?!constructor$)[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  role: z.enum([
    "ceo",
    "cto",
    "cmo",
    "cfo",
    "engineer",
    "designer",
    "pm",
    "qa",
    "devops",
    "researcher",
    "general",
  ]),
  soulTemplate: z
    .string()
    .regex(/^[a-z0-9-]+\.soul\.md$/)
    .optional(),
  budget: z.number().min(1).max(500),
  heartbeat: z
    .string()
    .trim()
    .max(150)
    .refine(schedule, "Must be a valid 5-field numeric cron expression"),
  toolsets: z.array(
    z.enum([
      "terminal",
      "file",
      "web",
      "browser",
      "code_execution",
      "vision",
      "mcp",
      "image_gen",
      "tts",
      "todo",
      "cronjob",
      "memory",
    ]),
  ),
  internetTools: z.array(z.enum(["jina", "xreach", "yt-dlp", "searxng"])).default([]),
  reportsTo: z.string().optional(),
  goals: z.array(z.string()).min(1),
});

export const CompanyTemplateSchema = z
  .object({
    name: z.string().min(1),
    mission: z.string().min(10),
    agents: z.array(AgentDefSchema).min(1),
  })
  .refine(
    (data) => {
      const slugs = new Set(data.agents.map((a) => a.slug));
      return (
        slugs.size === data.agents.length &&
        data.agents.every((a) => !a.reportsTo || slugs.has(a.reportsTo))
      );
    },
    { message: "Use unique slugs. reportsTo must reference an existing agent slug" },
  );

export type AgentDef = z.infer<typeof AgentDefSchema>;
export type CompanyTemplate = z.infer<typeof CompanyTemplateSchema>;
