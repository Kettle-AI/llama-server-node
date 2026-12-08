import { EventEmitter } from 'node:events'

export interface LlamaServerOptions {
  /** Path to llama-server (llama-server.exe on Windows), or [command, ...args] to start it through something else. */
  binary: string | string[]
  /** Path to the .gguf model to load. For a model split into parts, the first part. */
  model: string
  /** Tokens the chat can hold. Default 4096. */
  contextSize?: number
  /** Layers to put on the graphics card. Leave it out to use llama-server's default. */
  gpuLayers?: number
  threads?: number
  /** Default 127.0.0.1, so only this computer can reach it. */
  host?: string
  /** Default: a free port picked for you. */
  port?: number
  /** Default: a random key made for this server. */
  apiKey?: string
  /** Any other llama-server flags, like ['--jinja']. */
  args?: string[]
  /** How long to wait for the model to load. Default 5 minutes. */
  startTimeoutMs?: number
}

export type ServerState = 'stopped' | 'starting' | 'ready'

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | unknown[]
  [key: string]: unknown
}

export interface Timings {
  promptTokens: number
  promptMs: number
  /** Tokens in the reply. */
  tokens: number
  ms: number
  tokensPerSecond: number
}

export interface ChatOptions {
  /** Stops the reply part way. */
  signal?: AbortSignal
  /** Anything else to send with the request, like { temperature: 0.7, max_tokens: 512 }. */
  params?: Record<string, unknown>
}

export interface StreamOptions extends ChatOptions {
  /** Gets the model's thinking as it's written, for models that think before they answer. */
  onReasoning?: (text: string) => void
  onDone?: (info: { finishReason: string | null; timings: Timings | null }) => void
}

export interface Reply {
  text: string
  reasoning: string
  finishReason: string | null
  timings: Timings | null
}

export class LlamaServerError extends Error {
  /** The last lines llama-server printed before the error. */
  log: string[]
  exitCode: number | null
}

export class LlamaServer extends EventEmitter {
  constructor(options: LlamaServerOptions)
  readonly options: Required<Omit<LlamaServerOptions, 'gpuLayers' | 'threads' | 'port' | 'apiKey'>> & LlamaServerOptions
  readonly apiKey: string
  readonly state: ServerState
  readonly url: string
  readonly log: string[]

  start(): Promise<void>
  stop(): Promise<void>
  stream(messages: Message[], options?: StreamOptions): AsyncGenerator<string, void, undefined>
  chat(messages: Message[], options?: ChatOptions): Promise<Reply>
  tokenize(text: string): Promise<number[]>
  request(path: string, init?: RequestInit): Promise<Response>

  on(event: 'progress', listener: (progress: number) => void): this
  on(event: 'log', listener: (line: string) => void): this
  on(event: 'exit', listener: (info: { code: number | null; signal: string | null }) => void): this
  once(event: 'progress', listener: (progress: number) => void): this
  once(event: 'log', listener: (line: string) => void): this
  once(event: 'exit', listener: (info: { code: number | null; signal: string | null }) => void): this
}

export class SseParser {
  push(text: string): string[]
  end(): string[]
}

export function readEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<any, void, undefined>
export function freePort(host?: string): Promise<number>
