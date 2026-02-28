import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TaskManager } from '../lib/task-manager.js'

const createMockClient = () => ({
  session: {
    create: vi.fn(),
    promptAsync: vi.fn(),
    get: vi.fn(),
    status: vi.fn(),
    messages: vi.fn(),
    abort: vi.fn(),
    cancel: vi.fn(),
  },
  app: {
    log: vi.fn(),
  },
  tui: {
    showToast: vi.fn(),
  },
})

describe('TaskManager', () => {
  let taskManager: TaskManager
  let mockClient: any

  beforeEach(() => {
    mockClient = createMockClient()
    taskManager = new TaskManager(mockClient)
  })

  afterEach(() => {
    taskManager.destroy()
  })

  describe('getTask', () => {
    it('returns null for non-existent task', () => {
      const task = taskManager.getTask('non-existent')
      expect(task).toBeNull()
    })

    it('returns task when it exists', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      const retrieved = taskManager.getTask(task.id)
      expect(retrieved).not.toBeNull()
      expect(retrieved?.id).toBe(task.id)
    })
  })

  describe('listTasks', () => {
    it('returns empty array initially', () => {
      const tasks = taskManager.listTasks()
      expect(tasks).toEqual([])
    })

    it('returns all tasks without filter', async () => {
      mockClient.session.create
        .mockResolvedValueOnce({ data: { id: 'session-1' } })
        .mockResolvedValueOnce({ data: { id: 'session-2' } })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      await taskManager.startTask({
        prompt: 'task 1',
        agent: 'agent-1',
        parentSessionID: 'parent-1',
      })
      await taskManager.startTask({
        prompt: 'task 2',
        agent: 'agent-2',
        parentSessionID: 'parent-2',
      })

      const tasks = taskManager.listTasks()
      expect(tasks).toHaveLength(2)
    })

    it('filters tasks by parent session ID', async () => {
      mockClient.session.create
        .mockResolvedValueOnce({ data: { id: 'session-1' } })
        .mockResolvedValueOnce({ data: { id: 'session-2' } })
        .mockResolvedValueOnce({ data: { id: 'session-3' } })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      await taskManager.startTask({
        prompt: 'task 1',
        agent: 'agent-1',
        parentSessionID: 'parent-1',
      })
      await taskManager.startTask({
        prompt: 'task 2',
        agent: 'agent-2',
        parentSessionID: 'parent-1',
      })
      await taskManager.startTask({
        prompt: 'task 3',
        agent: 'agent-3',
        parentSessionID: 'parent-2',
      })

      const tasks = taskManager.listTasks('parent-1')
      expect(tasks).toHaveLength(2)
      expect(tasks.every((t) => t.parentSessionID === 'parent-1')).toBe(true)
    })
  })

  describe('isBackgroundSession', () => {
    it('returns false for undefined session ID', () => {
      expect(taskManager.isBackgroundSession(undefined)).toBe(false)
    })

    it('returns false for non-background session', () => {
      expect(taskManager.isBackgroundSession('random-session-id')).toBe(false)
    })

    it('returns true for background session', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      expect(taskManager.isBackgroundSession(task.sessionID)).toBe(true)
    })
  })

  describe('startTask', () => {
    it('creates session with title', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      expect(mockClient.session.create).toHaveBeenCalledWith({
        body: { title: 'Background task: test prompt' },
        query: undefined,
      })
    })

    it('includes directory in session creation when provided', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
        directory: '/test/dir',
      })

      expect(mockClient.session.create).toHaveBeenCalledWith({
        body: { title: 'Background task: test prompt' },
        query: { directory: '/test/dir' },
      })
    })

    it('calls promptAsync with agent and prompt', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      expect(mockClient.session.promptAsync).toHaveBeenCalledWith({
        path: { id: 'session-123' },
        body: {
          agent: 'test-agent',
          parts: [{ type: 'text', text: 'test prompt' }],
        },
      })
    })

    it('marks task as failed on error', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockRejectedValue(
        new Error('Session error')
      )

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      expect(task.status).toBe('failed')
      expect(task.errorMessage).toBe('Session error')
    })

    it('truncates long prompt descriptions', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      const longPrompt = 'a'.repeat(100)
      await taskManager.startTask({
        prompt: longPrompt,
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      expect(mockClient.session.create).toHaveBeenCalledWith({
        body: { title: `Background task: ${'a'.repeat(77)}...` },
        query: undefined,
      })
    })
  })

  describe('cancelTask', () => {
    it('returns false for non-existent task', async () => {
      const result = await taskManager.cancelTask('non-existent')
      expect(result).toBe(false)
    })

    it('returns false for completed task', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      task.status = 'completed'
      const result = await taskManager.cancelTask(task.id)
      expect(result).toBe(false)
    })

    it('cancels running task using abort', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.abort.mockResolvedValue(undefined)

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      const result = await taskManager.cancelTask(task.id)
      expect(result).toBe(true)
      expect(mockClient.session.abort).toHaveBeenCalledWith({
        path: { id: 'session-123' },
      })
      expect(task.status).toBe('cancelled')
    })

    it('cancels running task using cancel when abort not available', async () => {
      delete mockClient.session.abort
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.cancel.mockResolvedValue(undefined)

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      const result = await taskManager.cancelTask(task.id)
      expect(result).toBe(true)
      expect(mockClient.session.cancel).toHaveBeenCalledWith({
        path: { id: 'session-123' },
      })
    })
  })

  describe('getTaskMessages', () => {
    it('returns empty array for non-existent task', async () => {
      const messages = await taskManager.getTaskMessages('non-existent')
      expect(messages).toEqual([])
    })

    it('fetches and returns messages sorted by time', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.messages.mockResolvedValue({
        data: [
          {
            info: { role: 'user', time: { created: 100 } },
          },
          {
            info: { role: 'assistant', time: { created: 200 } },
          },
          {
            info: { role: 'user', time: { created: 50 } },
          },
        ],
      })

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      const messages = await taskManager.getTaskMessages(task.id)
      expect(messages).toHaveLength(3)
      expect(messages[0].info?.time?.created).toBe(50)
      expect(messages[2].info?.time?.created).toBe(200)
    })
  })

  describe('getTaskResult', () => {
    it('returns error message for non-existent task', async () => {
      const result = await taskManager.getTaskResult('non-existent')
      expect(result).toBe('Task not found.')
    })

    it('returns last assistant text result', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.messages.mockResolvedValue({
        data: [
          {
            info: { role: 'user' },
            parts: [{ type: 'text', text: 'user message' }],
          },
          {
            info: { role: 'assistant' },
            parts: [{ type: 'text', text: 'assistant result' }],
          },
        ],
      })

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      const result = await taskManager.getTaskResult(task.id)
      expect(result).toBe('assistant result')
    })

    it('returns no messages when no assistant message exists', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.messages.mockResolvedValue({
        data: [
          {
            info: { role: 'user' },
            parts: [{ type: 'text', text: 'user message' }],
          },
        ],
      })

      const task = await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      const result = await taskManager.getTaskResult(task.id)
      expect(result).toBe('No messages available yet.')
    })
  })

  describe('destroy', () => {
    it('clears all tasks', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      expect(taskManager.listTasks()).toHaveLength(1)

      taskManager.destroy()

      expect(taskManager.listTasks()).toHaveLength(0)
    })

    it('stops monitoring interval', async () => {
      const clearSpy = vi.spyOn(global, 'clearInterval')
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      await taskManager.startTask({
        prompt: 'test prompt',
        agent: 'test-agent',
        parentSessionID: 'parent-123',
      })

      taskManager.destroy()

      expect(clearSpy).toHaveBeenCalled()
    })
  })
})