// 測試環境沒有 cloudflare:workers，用最小的替身讓 worker 程式能載入
export class DurableObject<Env = unknown> {
  constructor(protected ctx: DurableObjectState, protected env: Env) {}
}
