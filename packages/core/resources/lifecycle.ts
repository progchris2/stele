export interface LifecycleResource {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface DatabaseConnection extends LifecycleResource {}
export interface RedisClient extends LifecycleResource {}
export interface QueueConsumer extends LifecycleResource {}
export interface ScheduledTask extends LifecycleResource {}
