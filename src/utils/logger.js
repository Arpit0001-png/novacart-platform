/**
 * Structured JSON logger for request tracing, audit events, and operational diagnostics.
 */
class StructuredLogger {
  constructor({ silent = false, service = 'novacart-api' } = {}) {
    this.silent = silent;
    this.service = service;
  }

  log(level, event, fields = {}) {
    if (this.silent) return;
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service: this.service,
      event,
      ...fields
    };
    const line = JSON.stringify(entry);
    if (level === 'error' || level === 'warn') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  }

  info(event, fields) {
    this.log('info', event, fields);
  }

  warn(event, fields) {
    this.log('warn', event, fields);
  }

  error(event, fields) {
    this.log('error', event, fields);
  }
}

module.exports = { StructuredLogger };
