import type { AgentDef, CompanyTemplate } from "./schemas.js";

export type { AgentDef, CompanyTemplate };

export interface CreateAgentRequest {
  name: string;
  role?: string;
  title?: string;
  adapterType: "process";
  adapterConfig: { command: string; args: string[]; cwd: string; timeoutSec: number };
  reportsTo?: string;
  budgetMonthlyCents?: number;
}

export interface CreateIssueRequest {
  idempotencyKey?: string;
  allowDuplicate?: boolean;
  parentId?: string;
  title: string;
  description?: string;
  status?: "backlog" | "todo" | "in_progress" | "done" | "cancelled";
  priority?: "urgent" | "high" | "medium" | "low" | "none";
  assigneeAgentId?: string;
  projectId?: string;
}

export interface CreateGoalRequest {
  title: string;
  description?: string;
  level?: "company" | "task";
}

export interface CreateSecretRequest {
  name: string;
  value: string;
  provider: string;
}

export interface Company {
  id: string;
  name: string;
  mission?: string;
}

export interface Agent {
  id: string;
  name: string;
  role?: string;
  status?: string;
}

export interface Issue {
  id: string;
  identifier: string;
  title: string;
  status: string;
}

export interface Goal {
  id: string;
  title: string;
}

export interface HealthCheck {
  status: string;
  deploymentMode?: string;
  deploymentExposure?: string;
  bootstrapStatus?: string;
}
