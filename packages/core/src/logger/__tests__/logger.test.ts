import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createLogger, Logger } from '../index.js';

function captureStdout(fn: () => void): string[] {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  fn();
  spy.mockRestore();
  return lines;
}

function parseLogLine(line: string): Record<string, unknown> {
  return JSON.parse(line.trim()) as Record<string, unknown>;
}

describe('createLogger', () => {
  it('returns a Logger instance', () => {
    const logger = createLogger('lambda:webhook-handler');
    expect(logger).toBeInstanceOf(Logger);
  });
});

describe('Logger — JSON output structure', () => {
  let logger: Logger;

  beforeEach(() => {
    logger = createLogger('test:service');
  });

  it('info() writes valid JSON to stdout', () => {
    const lines = captureStdout(() => logger.info('hello world'));
    expect(lines).toHaveLength(1);
    const entry = parseLogLine(lines[0]!);
    expect(entry['level']).toBe('INFO');
    expect(entry['message']).toBe('hello world');
    expect(entry['service']).toBe('test:service');
    expect(typeof entry['timestamp']).toBe('string');
  });

  it('debug() writes DEBUG level', () => {
    process.env['LOG_LEVEL'] = 'DEBUG';
    const lines = captureStdout(() => logger.debug('debug msg'));
    delete process.env['LOG_LEVEL'];
    const entry = parseLogLine(lines[0]!);
    expect(entry['level']).toBe('DEBUG');
  });

  it('warn() writes WARN level', () => {
    const lines = captureStdout(() => logger.warn('warn msg'));
    const entry = parseLogLine(lines[0]!);
    expect(entry['level']).toBe('WARN');
  });

  it('error() writes ERROR level', () => {
    const lines = captureStdout(() => logger.error('error msg'));
    const entry = parseLogLine(lines[0]!);
    expect(entry['level']).toBe('ERROR');
  });

  it('timestamp is ISO 8601', () => {
    const lines = captureStdout(() => logger.info('ts check'));
    const entry = parseLogLine(lines[0]!);
    const ts = entry['timestamp'] as string;
    expect(new Date(ts).toISOString()).toBe(ts);
  });

  it('includes service field', () => {
    const lines = captureStdout(() => logger.info('svc check'));
    const entry = parseLogLine(lines[0]!);
    expect(entry['service']).toBe('test:service');
  });

  it('each log line ends with newline', () => {
    const lines = captureStdout(() => logger.info('newline check'));
    expect(lines[0]).toMatch(/\n$/);
  });
});

describe('Logger — extra metadata', () => {
  it('includes extra field when provided', () => {
    const logger = createLogger('test:service');
    const lines = captureStdout(() => logger.info('with extra', { requestId: '123', count: 42 }));
    const entry = parseLogLine(lines[0]!);
    const extra = entry['extra'] as Record<string, unknown>;
    expect(extra['requestId']).toBe('123');
    expect(extra['count']).toBe(42);
  });

  it('omits extra field when not provided', () => {
    const logger = createLogger('test:service');
    const lines = captureStdout(() => logger.info('no extra'));
    const entry = parseLogLine(lines[0]!);
    expect('extra' in entry).toBe(false);
  });
});

describe('Logger — Error serialization', () => {
  it('serializes Error objects in extra with name, message, stack', () => {
    const logger = createLogger('test:service');
    const err = new Error('something broke');
    const lines = captureStdout(() => logger.error('caught error', { error: err }));
    const entry = parseLogLine(lines[0]!);
    const extra = entry['extra'] as Record<string, unknown>;
    const serializedErr = extra['error'] as Record<string, unknown>;
    expect(serializedErr['name']).toBe('Error');
    expect(serializedErr['message']).toBe('something broke');
    expect(typeof serializedErr['stack']).toBe('string');
  });

  it('serializes custom Error subclasses', () => {
    const logger = createLogger('test:service');
    const err = new TypeError('type mismatch');
    const lines = captureStdout(() => logger.error('type error', { error: err }));
    const entry = parseLogLine(lines[0]!);
    const extra = entry['extra'] as Record<string, unknown>;
    const serializedErr = extra['error'] as Record<string, unknown>;
    expect(serializedErr['name']).toBe('TypeError');
    expect(serializedErr['message']).toBe('type mismatch');
  });
});

describe('Logger — correlationId', () => {
  it('does not include correlationId by default', () => {
    const logger = createLogger('test:service');
    const lines = captureStdout(() => logger.info('no correlation'));
    const entry = parseLogLine(lines[0]!);
    expect('correlationId' in entry).toBe(false);
  });

  it('withCorrelationId returns a new Logger with correlationId bound', () => {
    const logger = createLogger('test:service');
    const child = logger.withCorrelationId('req-abc-123');
    const lines = captureStdout(() => child.info('with correlation'));
    const entry = parseLogLine(lines[0]!);
    expect(entry['correlationId']).toBe('req-abc-123');
  });

  it('child logger inherits service from parent', () => {
    const logger = createLogger('lambda:webhook-handler');
    const child = logger.withCorrelationId('req-xyz');
    const lines = captureStdout(() => child.info('checking service'));
    const entry = parseLogLine(lines[0]!);
    expect(entry['service']).toBe('lambda:webhook-handler');
  });

  it('parent logger is not mutated by withCorrelationId', () => {
    const logger = createLogger('test:service');
    const _child = logger.withCorrelationId('req-abc');
    const lines = captureStdout(() => logger.info('parent unchanged'));
    const entry = parseLogLine(lines[0]!);
    expect('correlationId' in entry).toBe(false);
  });

  it('all log methods on child include correlationId', () => {
    process.env['LOG_LEVEL'] = 'DEBUG';
    const logger = createLogger('test:service');
    const child = logger.withCorrelationId('corr-id-1');
    const levels = ['debug', 'info', 'warn', 'error'] as const;
    for (const level of levels) {
      const lines = captureStdout(() => child[level](`${level} message`));
      const entry = parseLogLine(lines[0]!);
      expect(entry['correlationId']).toBe('corr-id-1');
    }
    delete process.env['LOG_LEVEL'];
  });
});

describe('Logger — log level filtering', () => {
  let originalLogLevel: string | undefined;

  beforeEach(() => {
    originalLogLevel = process.env['LOG_LEVEL'];
  });

  afterEach(() => {
    if (originalLogLevel === undefined) {
      delete process.env['LOG_LEVEL'];
    } else {
      process.env['LOG_LEVEL'] = originalLogLevel;
    }
  });

  it('defaults to INFO, suppressing DEBUG', () => {
    delete process.env['LOG_LEVEL'];
    const logger = createLogger('test:service');
    const lines = captureStdout(() => {
      logger.debug('hidden');
      logger.info('visible');
    });
    expect(lines).toHaveLength(1);
    expect(parseLogLine(lines[0]!)['message']).toBe('visible');
  });

  it('LOG_LEVEL=WARN suppresses DEBUG and INFO', () => {
    process.env['LOG_LEVEL'] = 'WARN';
    const logger = createLogger('test:service');
    const lines = captureStdout(() => {
      logger.debug('hidden debug');
      logger.info('hidden info');
      logger.warn('visible warn');
      logger.error('visible error');
    });
    expect(lines).toHaveLength(2);
    expect(parseLogLine(lines[0]!)['level']).toBe('WARN');
    expect(parseLogLine(lines[1]!)['level']).toBe('ERROR');
  });

  it('LOG_LEVEL=DEBUG allows all levels', () => {
    process.env['LOG_LEVEL'] = 'DEBUG';
    const logger = createLogger('test:service');
    const lines = captureStdout(() => {
      logger.debug('d');
      logger.info('i');
      logger.warn('w');
      logger.error('e');
    });
    expect(lines).toHaveLength(4);
  });

  it('LOG_LEVEL=ERROR only allows ERROR', () => {
    process.env['LOG_LEVEL'] = 'ERROR';
    const logger = createLogger('test:service');
    const lines = captureStdout(() => {
      logger.debug('d');
      logger.info('i');
      logger.warn('w');
      logger.error('e');
    });
    expect(lines).toHaveLength(1);
    expect(parseLogLine(lines[0]!)['level']).toBe('ERROR');
  });

  it('accepts lowercase log level values', () => {
    process.env['LOG_LEVEL'] = 'warn';
    const logger = createLogger('test:service');
    const lines = captureStdout(() => {
      logger.info('hidden');
      logger.warn('visible');
    });
    expect(lines).toHaveLength(1);
    expect(parseLogLine(lines[0]!)['level']).toBe('WARN');
  });
});
