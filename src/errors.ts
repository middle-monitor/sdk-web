export class MiddleMonitorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MiddleMonitorError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ConfigError extends MiddleMonitorError {
  constructor(detail = 'apiUrl and service required') {
    super(detail);
    this.name = 'ConfigError';
  }
}

export class InvalidConfigValueError extends ConfigError {
  constructor(detail: string) {
    super(detail);
    this.name = 'InvalidConfigValueError';
  }
}

export class UnsupportedEnvironmentError extends MiddleMonitorError {
  constructor() {
    super('no window: use @middle-monitor/sdk on the server');
    this.name = 'UnsupportedEnvironmentError';
  }
}
