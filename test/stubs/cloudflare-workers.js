// Node stand-in for the "cloudflare:workers" module (tests only).
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
