export type TaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

type SessionStatusInfo =
  | { type: "idle" }
  | { type: "busy" }
  | { type: "retry"; attempt: number; message: string; next: number };

type SessionMessage = {
  info?: {
    id?: string;
    role?: string;
    time?: {
      created?: number;
      completed?: number;
    };
    error?: {
      name?: string;
      data?: {
        message?: string;
      };
    };
  };
  parts?: Array<{
    type?: string;
    text?: string;
    tool?: string;
    state?: {
      status?: string;
      output?: string;
      error?: string;
    };
  }>;
};

export interface BackgroundTask {
  id: string;
  sessionID: string;
  parentSessionID: string;
  description: string;
  agent: string;
  prompt: string;
  status: TaskStatus;
  startedAt?: Date;
  completedAt?: Date;
  notifiedCompletion?: boolean;
  directory?: string;
  errorMessage?: string;
}

type ClientLike = {
  session: {
    create: (input: {
      body: { parentID?: string; title?: string };
      query?: { directory?: string };
    }) => Promise<{ data: { id: string } }>;
    promptAsync: (input: {
      path: { id: string };
      body: {
        agent?: string;
        model?: { providerID: string; modelID: string };
        noReply?: boolean;
        parts: Array<{ type: string; text: string }>;
      };
    }) => Promise<void>;
    get?: (input: {
      path: { id: string };
    }) => Promise<{ data: { status?: string } }>;
    status?: (input?: {
      query?: { directory?: string };
    }) => Promise<{ data: Record<string, SessionStatusInfo> }>;
    messages: (input: {
      path: { id: string };
      query?: { limit?: number };
    }) => Promise<{ data: SessionMessage[] }>;
    abort?: (input: { path: { id: string } }) => Promise<void>;
    cancel?: (input: { path: { id: string } }) => Promise<void>;
  };
  app?: {
    log?: (input: {
      body: {
        level: "info" | "warn" | "error";
        message: string;
        service?: string;
      };
    }) => Promise<void> | void;
  };
  tui?: {
    showToast?: (input: {
      body: { message: string; variant?: "info" | "success" | "error" };
    }) => Promise<void> | void;
  };
};

type StartOptions = {
  prompt: string;
  agent: string;
  parentSessionID: string;
  directory?: string;
};

export class TaskManager {
  private readonly client: ClientLike;
  private readonly tasks = new Map<string, BackgroundTask>();
  private counter = 0;
  private monitorInterval: NodeJS.Timeout | null = null;

  constructor(client: ClientLike) {
    this.client = client;
  }

  getTask(taskId: string): BackgroundTask | null {
    return this.tasks.get(taskId) ?? null;
  }

  listTasks(parentSessionID?: string): BackgroundTask[] {
    const items = Array.from(this.tasks.values());
    if (!parentSessionID) return items;
    return items.filter((task) => task.parentSessionID === parentSessionID);
  }

  isBackgroundSession(sessionID?: string): boolean {
    if (!sessionID) return false;
    for (const task of this.tasks.values()) {
      if (task.sessionID === sessionID) return true;
    }
    return false;
  }

  async startTask(options: StartOptions): Promise<BackgroundTask> {
    const taskId = this.createTaskID();
    const description = this.buildTaskDescription(options.prompt);
    const title = `Background task: ${description}`;
    const response = await this.client.session.create({
      body: { title },
      query: options.directory ? { directory: options.directory } : undefined,
    });

    const session = response.data;

    const task: BackgroundTask = {
      id: taskId,
      sessionID: session.id,
      parentSessionID: options.parentSessionID,
      description,
      agent: options.agent,
      prompt: options.prompt,
      status: "running",
      startedAt: new Date(),
      directory: options.directory,
    };

    this.tasks.set(taskId, task);

    try {
      await this.client.session.promptAsync({
        path: { id: session.id },
        body: {
          agent: options.agent,
          parts: [{ type: "text", text: options.prompt }],
        },
      });
    } catch (error) {
      const errorMessage = (error as Error)?.message ?? "Unknown error"
      task.status = "failed";
      task.errorMessage = errorMessage
      task.completedAt = new Date();
      await this.client.app?.log?.({
        body: {
          service: "background-tasks",
          level: "error",
          message:
            `Background task failed to start: ${task.description} (${task.id}) - ${errorMessage}`,
        },
      });
      await this.client.tui?.showToast?.({
        body: {
          message: `Background task failed: ${task.description} (${task.id}) - ${errorMessage}`,
          variant: "error",
        },
      });
      return task;
    }

    await this.notifyStart(task);
    this.startMonitoring();

    return task;
  }

  async getTaskStatus(
    taskId: string,
    update = true,
  ): Promise<BackgroundTask | null> {
    const task = this.getTask(taskId);
    if (!task) return null;
    if (!update) return task;

    const status = await this.determineTaskStatus(task);
    task.status = status;
    if (
      status === "completed" ||
      status === "failed" ||
      status === "cancelled"
    ) {
      task.completedAt ??= new Date();
      if (!task.notifiedCompletion && status !== "cancelled") {
        task.notifiedCompletion = true;
        await this.notifyTaskCompletion(task);
        await this.notifyParentSessionCompletion(task);
      }
    }

    return task;
  }

  async getTaskResult(taskId: string): Promise<string> {
    const task = this.getTask(taskId);
    if (!task) return "Task not found.";

    try {
      const messages = await this.getTaskMessages(taskId, 50);
      const lastAssistant = [...messages]
        .reverse()
        .find((message) => message.info?.role === "assistant");
      if (!lastAssistant) return "No messages available yet.";

      const parts = lastAssistant.parts ?? [];
      const text = parts
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("");

      return text.trim() || "No messages available yet.";
    } catch (error) {
      await this.client.app?.log?.({
        body: {
          service: "background-tasks",
          level: "warn",
          message: `Failed to get result for task ${task.id}: ${
            (error as Error)?.message ?? "Unknown error"
          }`,
        },
      });
      return "Failed to fetch task result.";
    }
  }

  async cancelTask(taskId: string): Promise<boolean> {
    const task = this.getTask(taskId);
    if (!task) return false;
    if (task.status === "completed" || task.status === "failed") return false;

    try {
      if (this.client.session.abort) {
        await this.client.session.abort({ path: { id: task.sessionID } });
      } else if (this.client.session.cancel) {
        await this.client.session.cancel({ path: { id: task.sessionID } });
      }
    } catch (error) {
      await this.client.app?.log?.({
        body: {
          service: "background-tasks",
          level: "warn",
          message: `Failed to cancel task ${task.id}: ${
            (error as Error)?.message ?? "Unknown error"
          }`,
        },
      });
    }

    task.status = "cancelled";
    task.completedAt = new Date();
    await this.notifyCancellation(task);
    return true;
  }

  async getTaskMessages(taskId: string, limit = 50): Promise<SessionMessage[]> {
    const task = this.getTask(taskId);
    if (!task) return [];
    try {
      const response = await this.client.session.messages({
        path: { id: task.sessionID },
        query: { limit },
      });
      const messages = response.data ?? [];
      return messages.slice().sort((a, b) => {
        const aTime = a.info?.time?.created ?? 0;
        const bTime = b.info?.time?.created ?? 0;
        return aTime - bTime;
      });
    } catch (error) {
      await this.client.app?.log?.({
        body: {
          service: "background-tasks",
          level: "warn",
          message: `Failed to fetch messages for task ${task.id}: ${
            (error as Error)?.message ?? "Unknown error"
          }`,
        },
      });
      return [];
    }
  }

  private createTaskID(): string {
    this.counter += 1;
    const stamp = Date.now().toString(36);
    return `bg_${stamp}_${this.counter}`;
  }

  private buildTaskDescription(prompt: string): string {
    const line = prompt.split("\n")[0]?.trim() ?? "";
    if (!line) return "Background task";
    if (line.length <= 80) return line;
    return `${line.slice(0, 77)}...`;
  }

  private async determineTaskStatus(task: BackgroundTask): Promise<TaskStatus> {
    if (task.status === "cancelled") return "cancelled";

    const sessionStatus = await this.getSessionStatus(task);
    if (sessionStatus?.type === "busy" || sessionStatus?.type === "retry") {
      return "running";
    }

    const messages = await this.getTaskMessages(task.id, 10);
    if (messages.length === 0) {
      const elapsed = Date.now() - (task.startedAt?.getTime() ?? Date.now());
      const TIMEOUT_MS = 10000;
      if ((sessionStatus?.type === "idle" || !sessionStatus) && elapsed > TIMEOUT_MS) {
        const errorMsg = `Task timed out: no messages received after ${Math.floor(
          elapsed / 1000
        )}s. The agent "${task.agent}" or model may not exist.`
        task.errorMessage = errorMsg
        await this.client.app?.log?.({
          body: {
            service: "background-tasks",
            level: "error",
            message: `Task ${task.id} ${errorMsg}`,
          },
        });
        return "failed";
      }
      return "pending";
    }

    const lastMessage = messages[messages.length - 1];
    const lastRole = lastMessage?.info?.role;
    const lastAssistant = [...messages]
      .reverse()
      .find((message) => message.info?.role === "assistant");
    const assistantError = lastAssistant?.info?.error;
    const assistantCompleted = Boolean(lastAssistant?.info?.time?.completed);

    if (assistantError) {
      const errorMsg = assistantError.data?.message ?? assistantError.name ?? "Unknown error"
      task.errorMessage = errorMsg
      return "failed";
    }

    if (sessionStatus?.type === "idle" || !sessionStatus) {
      if (lastAssistant) return assistantCompleted ? "completed" : "running";
      const elapsed = Date.now() - (task.startedAt?.getTime() ?? Date.now());
      const TIMEOUT_MS = 10000;
      if (elapsed > TIMEOUT_MS) {
        const errorMsg = `Task timed out: session idle for ${Math.floor(
          elapsed / 1000
        )}s without assistant response. The agent "${task.agent}" or model may not exist.`
        task.errorMessage = errorMsg
        await this.client.app?.log?.({
          body: {
            service: "background-tasks",
            level: "error",
            message: `Task ${task.id} ${errorMsg}`,
          },
        });
        return "failed";
      }
      return "pending";
    }

    if (lastRole === "assistant") {
      return assistantCompleted ? "completed" : "running";
    }
    if (lastRole === "user" && lastAssistant) return "completed";
    if (lastRole === "user") return "running";
    return "pending";
  }

  private async getSessionStatus(
    task: BackgroundTask,
  ): Promise<SessionStatusInfo | null> {
    if (!this.client.session.status) return null;
    try {
      const response = await this.client.session.status({
        query: task.directory ? { directory: task.directory } : undefined,
      });
      return response?.data?.[task.sessionID] ?? null;
    } catch (error) {
      await this.client.app?.log?.({
        body: {
          service: "background-tasks",
          level: "warn",
          message: `Failed to get session status for task ${task.id}: ${
            (error as Error)?.message ?? "Unknown error"
          }`,
        },
      });
      return null;
    }
  }

  private async notifyTaskCompletion(task: BackgroundTask): Promise<void> {
    const statusLabel = task.status === "failed" ? "failed" : "completed";
    const message = task.status === "failed" && task.errorMessage
      ? `Background task ${statusLabel}: ${task.description} (${task.id}) - ${task.errorMessage}`
      : `Background task ${statusLabel}: ${task.description} (${task.id})`

    await this.client.app?.log?.({
      body: {
        service: "background-tasks",
        level: task.status === "failed" ? "error" : "info",
        message,
      },
    });
    await this.client.tui?.showToast?.({
      body: {
        message,
        variant: task.status === "failed" ? "error" : "success",
      },
    });
  }

  private async notifyParentSessionCompletion(
    task: BackgroundTask,
  ): Promise<void> {
    if (!task.parentSessionID) return;
    const statusLabel = task.status === "failed" ? "failed" : "completed";
    const lines = [
      `Task ${statusLabel}: ${task.description} (${task.id})`,
    ];

    if (task.status === "failed" && task.errorMessage) {
      lines.push(`Error: ${task.errorMessage}`);
    }

    lines.push(`Use background_task_result(task_id="${task.id}") to view the result.`);

    try {
      await this.client.session.promptAsync({
        path: { id: task.parentSessionID },
        body: {
          noReply: false,
          parts: [{ type: "text", text: lines.join("\n") }],
        },
      });
    } catch (error) {
      await this.client.app?.log?.({
        body: {
          service: "background-tasks",
          level: "warn",
          message: `Failed to notify parent session for task ${task.id}: ${
            (error as Error)?.message ?? "Unknown error"
          }`,
        },
      });
    }
  }

  private async notifyStart(task: BackgroundTask): Promise<void> {
    await this.client.app?.log?.({
      body: {
        service: "background-tasks",
        level: "info",
        message: `Background task started: ${task.description} (${task.id})`,
      },
    });
    await this.client.tui?.showToast?.({
      body: {
        message: `Background task started: ${task.description} (${task.id})`,
        variant: "info",
      },
    });
  }

  private async notifyCancellation(task: BackgroundTask): Promise<void> {
    await this.client.app?.log?.({
      body: {
        service: "background-tasks",
        level: "warn",
        message: `Background task cancelled: ${task.description} (${task.id})`,
      },
    });
    await this.client.tui?.showToast?.({
      body: {
        message: `Background task cancelled: ${task.description} (${task.id})`,
        variant: "error",
      },
    });
  }

  private startMonitoring(): void {
    if (this.monitorInterval) return;
    this.monitorInterval = setInterval(async () => {
      await this.updateToast();
    }, 2000);
  }

  private stopMonitoring(): void {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
  }

  destroy(): void {
    this.stopMonitoring();
    this.tasks.clear();
  }

  private async updateToast(): Promise<void> {
    try {
      const activeTasks = await this.getActiveTasks();
      if (activeTasks.length === 0) {
        this.stopMonitoring();
        await this.client.tui?.showToast?.({
          body: {
            message: "✓ All tasks completed",
            variant: "success",
          },
        });
        return;
      }

      const lines = [
        "Background Tasks:",
        "─".repeat(40),
        ...activeTasks.map((task) => {
          const icon = task.status === "running"
            ? "▶"
            : task.status === "pending"
            ? "⏳"
            : "✓";
          const elapsed = this.formatDuration(task.startedAt);
          return `${icon} ${task.description} (${elapsed})`;
        }),
        `Total: ${activeTasks.length} task(s)`,
      ];

      await this.client.tui?.showToast?.({
        body: {
          message: lines.join("\n"),
          variant: "info",
        },
      });
    } catch (error) {
      await this.client.app?.log?.({
        body: {
          service: "background-tasks",
          level: "error",
          message: `Failed to update toast: ${
            (error as Error)?.message ?? "Unknown error"
          }`,
        },
      });
    }
  }

  private async getActiveTasks(): Promise<BackgroundTask[]> {
    const tasks = Array.from(this.tasks.values());
    const updated: BackgroundTask[] = [];

    for (const task of tasks) {
      await this.getTaskStatus(task.id, true);
      if (
        task.status !== "completed" &&
        task.status !== "failed" &&
        task.status !== "cancelled"
      ) {
        updated.push(task);
      }
    }

    return updated;
  }

  private formatDuration(start?: Date): string {
    if (!start) return "0s";
    const diff = Date.now() - start.getTime();
    const seconds = Math.floor(diff / 1000);
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins <= 0) return `${secs}s`;
    return `${mins}m ${secs}s`;
  }
}
