export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

const LOG_LEVEL_ORDER: Record<LogLevel, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

function getConfiguredLevel(): LogLevel {
  const raw = process.env['LOG_LEVEL']?.toUpperCase();
  if (raw !== undefined && raw in LOG_LEVEL_ORDER) {
    return raw as LogLevel;
  }
  return 'INFO';
}

function serializeExtra(extra: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extra)) {
    if (value instanceof Error) {
      result[key] = {
        name: value.name,
        message: value.message,
        stack: value.stack,
      };
    } else {
      result[key] = value;
    }
  }
  return result;
}

export class Logger {
  private readonly service: string;
  private readonly correlationId: string | undefined;

  constructor(service: string, correlationId?: string) {
    this.service = service;
    this.correlationId = correlationId;
  }

  withCorrelationId(id: string): Logger {
    return new Logger(this.service, id);
  }

  debug(msg: string, extra?: Record<string, unknown>): void {
    this.write('DEBUG', msg, extra);
  }

  info(msg: string, extra?: Record<string, unknown>): void {
    this.write('INFO', msg, extra);
  }

  warn(msg: string, extra?: Record<string, unknown>): void {
    this.write('WARN', msg, extra);
  }

  error(msg: string, extra?: Record<string, unknown>): void {
    this.write('ERROR', msg, extra);
  }

  private write(level: LogLevel, message: string, extra?: Record<string, unknown>): void {
    if (LOG_LEVEL_ORDER[level] < LOG_LEVEL_ORDER[getConfiguredLevel()]) {
      return;
    }

    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      message,
      service: this.service,
    };

    if (this.correlationId !== undefined) {
      entry['correlationId'] = this.correlationId;
    }

    if (extra !== undefined) {
      const serialized = serializeExtra(extra);
      entry['extra'] = serialized;
    }

    process.stdout.write(JSON.stringify(entry) + '\n');
  }
}

export function createLogger(service: string): Logger {
  return new Logger(service);
}
