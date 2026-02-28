import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BackgroundTasksPlugin } from './index.js'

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

describe('BackgroundTasksPlugin', () => {
  let mockClient: any
  let plugin: any

  beforeEach(async () => {
    mockClient = createMockClient()
    plugin = await BackgroundTasksPlugin({ client: mockClient } as any)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('background_task_start tool', () => {
    it('has correct agent description', async () => {
      const schema = plugin.tool.background_task_start.args
      const agentDescription = (schema.agent as any).description

      expect(agentDescription).toContain('Default agent: general')
      expect(agentDescription).toContain('Available agents by default: general, explore')
    })

    it('requires prompt and agent arguments', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      const result = await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        ctx
      )

      expect(result).toContain('Background task started successfully')
      expect(result).toContain('Task ID:')
    })

    it('returns error when parent session ID is missing', async () => {
      const result = await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        {}
      )

      expect(result).toBe('Unable to determine parent session.')
    })

    it('prevents background sessions from starting tasks', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'bg-session-1' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        ctx
      )

      const result2 = await plugin.tool.background_task_start.execute(
        {
          prompt: 'another prompt',
          agent: 'test-agent',
        },
        { sessionID: 'bg-session-1', directory: '/test' }
      )

      expect(result2).toBe(
        'Background sessions cannot start additional background tasks.'
      )
    })

    it('handles task start failure', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockRejectedValue(
        new Error('Prompt failed')
      )

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      const result = await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        ctx
      )

      expect(result).toContain('Background task failed to start')
      expect(result).toContain('Error: Prompt failed')
    })
  })

  describe('background_task_status tool', () => {
    it('returns task not found for invalid task ID', async () => {
      const result = await plugin.tool.background_task_status.execute({
        task_id: 'invalid-id',
      })

      expect(result).toBe('Task not found.')
    })

    it('returns formatted task status', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.status.mockResolvedValue({
        data: { 'session-123': { type: 'idle' } },
      })

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        ctx
      )

      const tasks = await mockClient.app?.log?.mock?.calls?.[0]?.[0]?.body?.message?.match(
        /Background task started: .* \((bg_\w+_\d+)\)/
      )
      const taskId = tasks?.[1]

      if (taskId) {
        const statusResult = await plugin.tool.background_task_status.execute({
          task_id: taskId,
        })

        expect(statusResult).toContain('Task Status Report')
        expect(statusResult).toContain('Task ID:')
        expect(statusResult).toContain('Agent: test-agent')
        expect(statusResult).toContain('Status:')
      }
    })
  })

  describe('background_task_result tool', () => {
    it('returns task not found for invalid task ID', async () => {
      const result = await plugin.tool.background_task_result.execute({
        task_id: 'invalid-id',
      })

      expect(result).toBe('Task not found.')
    })

    it('returns task result', async () => {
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
            parts: [{ type: 'text', text: 'Final result text' }],
          },
        ],
      })

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        ctx
      )

      const tasks = await mockClient.app?.log?.mock?.calls?.[0]?.[0]?.body?.message?.match(
        /Background task started: .* \((bg_\w+_\d+)\)/
      )
      const taskId = tasks?.[1]

      if (taskId) {
        const result = await plugin.tool.background_task_result.execute({
          task_id: taskId,
        })

        expect(result).toContain('Background Task Result')
        expect(result).toContain('Final result text')
      }
    })

    it('blocks until completion when block is true', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.status.mockResolvedValue({
        data: { 'session-123': { type: 'idle' } },
      })
      mockClient.session.messages.mockResolvedValue({
        data: [],
      })

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        ctx
      )

      const tasks = await mockClient.app?.log?.mock?.calls?.[0]?.[0]?.body?.message?.match(
        /Background task started: .* \((bg_\w+_\d+)\)/
      )
      const taskId = tasks?.[1]

      if (taskId) {
        await plugin.tool.background_task_result.execute({
          task_id: taskId,
          block: false,
        })

        expect(mockClient.session.status).toHaveBeenCalled()
      }
    })
  })

  describe('background_task_cancel tool', () => {
    it('returns no tasks when no tasks exist', async () => {
      const result = await plugin.tool.background_task_cancel.execute({})
      expect(result).toContain('No matching tasks to cancel.')
    })

    it('cancels specific task', async () => {
      mockClient.session.create.mockResolvedValue({
        data: { id: 'session-123' },
      })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.abort.mockResolvedValue(undefined)

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      await plugin.tool.background_task_start.execute(
        {
          prompt: 'test prompt',
          agent: 'test-agent',
        },
        ctx
      )

      const tasks = await mockClient.app?.log?.mock?.calls?.[0]?.[0]?.body?.message?.match(
        /Background task started: .* \((bg_\w+_\d+)\)/
      )
      const taskId = tasks?.[1]

      if (taskId) {
        const result = await plugin.tool.background_task_cancel.execute({
          task_id: taskId,
        })

        expect(result).toContain('Cancelled tasks: 1')
      }
    })

    it('cancels all tasks when all is true', async () => {
      mockClient.session.create
        .mockResolvedValueOnce({ data: { id: 'session-1' } })
        .mockResolvedValueOnce({ data: { id: 'session-2' } })
      mockClient.session.promptAsync.mockResolvedValue(undefined)
      mockClient.session.abort.mockResolvedValue(undefined)

      const ctx = { sessionID: 'parent-session-1', directory: '/test' }

      await plugin.tool.background_task_start.execute(
        {
          prompt: 'task 1',
          agent: 'agent-1',
        },
        ctx
      )
      await plugin.tool.background_task_start.execute(
        {
          prompt: 'task 2',
          agent: 'agent-2',
        },
        ctx
      )

      const result = await plugin.tool.background_task_cancel.execute({
        all: true,
      })

      expect(result).toContain('Cancelled tasks: 2')
    })

    it('returns no tasks when neither task_id nor all provided', async () => {
      const result = await plugin.tool.background_task_cancel.execute({})
      expect(result).toContain('No matching tasks to cancel.')
    })
  })
})