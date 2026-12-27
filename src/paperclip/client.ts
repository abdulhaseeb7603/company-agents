import type {
  Company, Agent, Issue, Goal, HealthCheck,
  CreateAgentRequest, CreateIssueRequest, CreateGoalRequest, CreateSecretRequest,
} from "../types.js";

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 250;

export class PaperclipClient {
  private baseUrl: string;
  private headers: Record<string, string>;

  constructor(apiUrl: string, token: string, session?:string) {
    this.baseUrl = apiUrl;
    this.headers = {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(session ? { Cookie: session, Origin: new URL(apiUrl).origin } : {}),
    };
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    let lastError: Error | undefined;

    const limit = options.method ? 1 : MAX_RETRIES;
    for (let attempt = 0; attempt < limit; attempt++) {
      try {
        const response = await fetch(url, {
          ...options, signal: AbortSignal.timeout(30000), redirect: "error",
          headers: { ...this.headers, ...options.headers as Record<string, string> },
        });

        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          const error = new Error(
            `Paperclip API error: ${response.status} ${options.method??"GET"} ${path} ${response.statusText} - ${JSON.stringify(body)}`
          );
          (error as unknown as Record<string, unknown>).status = response.status;

          if (response.status < 500) {
            throw error;
          }

          lastError = error;
          if (attempt < limit - 1) {
            await new Promise(r => setTimeout(r, RETRY_DELAY_MS * (attempt + 1)));
            continue;
          }
          throw error;
        }

        const text = await response.text();
        if (!text) return undefined as unknown as T;
        return JSON.parse(text) as T;
      } catch (error) {
        if (error instanceof Error && (error as unknown as Record<string, unknown>).status) {
          throw error;
        }
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < limit - 1) {
          await new Promise(r => setTimeout(r, RETRY_DELAY_MS * (attempt + 1)));
          continue;
        }
      }
    }

    throw lastError ?? new Error("Request failed after retries");
  }

  async claimFirstAdmin():Promise<void> {
    await this.request("/api/bootstrap/claim",{method:"POST",body:"{}"});
  }

  async issueStatus(id:string) {
    return this.request<{status:string}>("/api/issues/"+id);
  }

  async officeIssue(id: string) {
    return this.request<unknown>("/api/issues/" + encodeURIComponent(id));
  }

  // The issue status transition asks Paperclip to stop its bound heartbeat.
  // Verify that no runs remain instead of assuming a PATCH killed a process.
  async cancelOfficeIssue(id: string) {
    return this.request<unknown>("/api/issues/" + encodeURIComponent(id), {
      method: "PATCH", body: JSON.stringify({ status: "cancelled" }),
    });
  }

  async officeLiveRuns(id: string) {
    return this.request<unknown[]>("/api/issues/" + encodeURIComponent(id) + "/live-runs");
  }

  async officeIssues(company: string, search?: { agent: string; marker: string }) {
    const query = new URLSearchParams({ includeRoutineExecutions: "true" });
    if (search) {
      query.set("assigneeAgentId", search.agent);
      query.set("q", search.marker);
      query.set("limit", "10");
    } else {
      query.set("view", "index");
      query.set("status", "todo,in_progress,running");
      query.set("limit", "1000");
    }
    return this.request<unknown[]>("/api/companies/" + encodeURIComponent(company) + "/issues?" + query);
  }

  async comments(id: string, limit?: number) {
    const query = limit ? "?order=desc&limit=" + limit : "";
    return this.request<{ body: string; createdAt: string; authorAgentId?: string | null }[]>("/api/issues/" + id + "/comments" + query);
  }

  async healthCheck(): Promise<HealthCheck> {
    return this.request<HealthCheck>("/api/health");
  }

  async createCompany(name: string, mission: string): Promise<Company> {
    return this.request<Company>("/api/companies", {
      method: "POST",
      body: JSON.stringify({ name, description: mission }),
    });
  }

  async setHiringApproval(id: string, required: boolean): Promise<void> {
    await this.request("/api/companies/" + id, {
      method: "PATCH", body: JSON.stringify({ requireBoardApprovalForNewAgents: required }),
    });
  }

  async listProjects(companyId: string): Promise<{ id: string; name: string; companyId: string }[]> {
    return this.request("/api/companies/" + companyId + "/projects");
  }

  async createProject(id: string, name: string, idempotencyKey?: string): Promise<{ id: string }> {
    return this.request("/api/companies/" + id + "/projects", {
      method: "POST", body: JSON.stringify({ name, idempotencyKey }),
    });
  }

  async createRoutine(id: string, routine: {
    title: string; description: string; assigneeAgentId: string; projectId: string;
    goalId: string; status: "active" | "paused";
  }): Promise<{id: string}> {
    return this.request("/api/companies/" + id + "/routines", {
      method: "POST", body: JSON.stringify(routine),
    });
  }

  async scheduleRoutine(id: string, cronExpression: string, timezone: string): Promise<void> {
    await this.request("/api/routines/" + id + "/triggers", {
      method: "POST", body: JSON.stringify({ kind: "schedule", cronExpression, timezone }),
    });
  }

  async pauseRoutine(id: string): Promise<void> {
    await this.request("/api/routines/" + id, { method: "PATCH", body: JSON.stringify({ status: "paused" }) });
  }

  async pauseAgent(id: string): Promise<void> {
    await this.request("/api/agents/" + id + "/pause", { method: "POST", body: "{}" });
  }

  async createAgent(companyId: string, agent: CreateAgentRequest): Promise<Agent> {
    return this.request<Agent>(`/api/companies/${companyId}/agents`, {
      method: "POST",
      body: JSON.stringify(agent),
    });
  }

  async createAgentKey(agentId: string): Promise<{ key: string }> {
    return this.request<{ key: string }>(`/api/agents/${agentId}/keys`, {
      method: "POST",
    });
  }

  async createIssue(companyId: string, issue: CreateIssueRequest): Promise<Issue> {
    return this.request<Issue>(`/api/companies/${companyId}/issues`, {
      method: "POST",
      body: JSON.stringify(issue),
    });
  }

  async createGoal(companyId: string, goal: CreateGoalRequest): Promise<Goal> {
    return this.request<Goal>(`/api/companies/${companyId}/goals`, {
      method: "POST",
      body: JSON.stringify(goal),
    });
  }

  async createSecret(companyId: string, secret: CreateSecretRequest): Promise<void> {
    await this.request<unknown>(`/api/companies/${companyId}/secrets`, {
      method: "POST",
      body: JSON.stringify(secret),
    });
  }

  async listAgents(companyId: string): Promise<Agent[]> {
    return this.request<Agent[]>(`/api/companies/${companyId}/agents`);
  }

  async listIssues(companyId: string, recent?: number): Promise<Issue[]> {
    const query = recent ? "?includeRoutineExecutions=true&sortField=updated&sortDir=desc&limit=" + recent : "";
    return this.request<Issue[]>(`/api/companies/${companyId}/issues` + query);
  }
}
