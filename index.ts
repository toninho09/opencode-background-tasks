import type { Plugin } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin/tool";
import { TaskManager } from "./lib/task-manager.js";

const divider = "-".repeat(40);
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isTerminal = (status: string) =>
  status === "completed" || status === "failed" || status === "cancelled";

const formatDuration = (start?: Date, end?: Date): string => {
  if (!start) return "n/a";
  const endTime = end?.getTime() ?? Date.now();
  const diff = Math.max(0, endTime - start.getTime());
  const seconds = Math.floor(diff / 1000);
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
};

const statusIcon = (status: string) =>
  status === "completed"
    ? "ok"
    : status === "failed"
    ? "warn"
    : status === "cancelled"
    ? "cancelled"
    : status === "running"
    ? "running"
    : "pending";

const getContextMeta = (ctx: Record<string, unknown>) => ({
  parentSessionID: (ctx as any)?.sessionID,
  directory: (ctx as any)?.directory,
});

export const BackgroundTasksPlugin: Plugin = async ({ client }) => {
  const taskManager = new TaskManager(client as unknown as any);

  return {
    tool: {
      background_task_start: tool({
        description: "Start a background agent task. Agents must be ones already available in your OpenCode setup.",
        args: {
          prompt: tool.schema.string().min(1),
          agent: tool.schema
            .string()
            .min(1)
            .describe("Default agent: general. Available agents by default: general, explore"),
        },
        execute: async (args, ctx) => {
          const meta = getContextMeta(ctx);
          if (!meta.parentSessionID) {
            return "Unable to determine parent session.";
          }
          if (taskManager.isBackgroundSession(meta.parentSessionID)) {
            return "Background sessions cannot start additional background tasks.";
          }

          const task = await taskManager.startTask({
            prompt: args.prompt,
            agent: args.agent,
            parentSessionID: meta.parentSessionID,
            directory: meta.directory,
          });

          if (task.status === "failed") {
            return [
              "Background task failed to start.",
              "",
              `Task ID: ${task.id}`,
              `Agent: ${task.agent}`,
              `Error: ${task.errorMessage ?? "Unknown error"}`,
            ].join("\n");
          }

          return [
            "Background task started successfully.",
            "Agents and models must be ones already available in your OpenCode setup.",
            "",
            `Task ID: ${task.id}`,
            `Agent: ${task.agent}`,
            "",
            "The system will notify you when this task completes.",
            `Use background_task_status(task_id="${task.id}") to check progress.`,
            `Use background_task_result(task_id="${task.id}") to retrieve results.`,
          ].join("\n");
        },
      }),
      background_task_status: tool({
        description: "Check the status of a background task",
        args: {
          task_id: tool.schema.string().min(1),
        },
        execute: async (args) => {
          const task = await taskManager.getTaskStatus(args.task_id, true);
          if (!task) return "Task not found.";

          const duration = formatDuration(task.startedAt, task.completedAt);
          const started = task.startedAt ? task.startedAt.toISOString() : "n/a";

          return [
            "Task Status Report:",
            divider,
            "",
            `Task ID: ${task.id}`,
            `Agent: ${task.agent}`,
            "",
            `Status: ${statusIcon(task.status)} ${task.status}`,
            `Started: ${started}`,
            `Duration: ${duration}`,
            "",
            divider,
          ].join("\n");
        },
      }),
      background_task_result: tool({
        description: "Get the result of a background task",
        args: {
          task_id: tool.schema.string().min(1),
          block: tool.schema.boolean().optional(),
          timeout: tool.schema.number().int().min(1000).max(300000).optional(),
        },
        execute: async (args) => {
          const timeout = args.timeout ?? 60000;
          if (args.block) {
            const start = Date.now();
            while (Date.now() - start < timeout) {
              const task = await taskManager.getTaskStatus(args.task_id, false);
              if (!task) return "Task not found.";
              if (isTerminal(task.status)) break;
              await delay(1000);
            }
          }

          const task = await taskManager.getTaskStatus(args.task_id, true);
          if (!task) return "Task not found.";

          const result = await taskManager.getTaskResult(args.task_id);

          const duration = formatDuration(task.startedAt, task.completedAt);
          const completed = task.completedAt
            ? task.completedAt.toISOString()
            : "n/a";

          return [
            "Background Task Result:",
            divider,
            "",
            `Task ID: ${task.id}`,
            `Agent: ${task.agent}`,
            `Status: ${statusIcon(task.status)} ${task.status}`,
            `Completed: ${completed}`,
            `Duration: ${duration}`,
            "",
            result,
            "",
            divider,
          ].join("\n");
        },
      }),
      background_task_cancel: tool({
        description: "Cancel a background task",
        args: {
          task_id: tool.schema.string().min(1).optional(),
          all: tool.schema.boolean().optional(),
        },
        execute: async (args) => {
          const tasks = args.all
            ? taskManager.listTasks()
            : args.task_id
            ? [taskManager.getTask(args.task_id)].filter(Boolean)
            : [];
          if (tasks.length === 0) return "No matching tasks to cancel.";

          let cancelled = 0;
          for (const task of tasks) {
            if (!task) continue;
            const didCancel = await taskManager.cancelTask(task.id);
            if (didCancel) cancelled += 1;
          }

          return [
            "Task Cancelled:",
            divider,
            "",
            `Cancelled tasks: ${cancelled}`,
            "",
            divider,
          ].join("\n");
        },
      }),
    },
  };
};

export default BackgroundTasksPlugin;
