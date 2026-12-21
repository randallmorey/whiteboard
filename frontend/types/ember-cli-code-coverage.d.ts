declare module 'ember-cli-code-coverage/test-support' {
  export function sendCoverage(callback?: () => void): Promise<void>;
}
