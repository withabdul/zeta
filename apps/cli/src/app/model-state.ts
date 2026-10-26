import type { AgentSdkEngine } from "@zeta/claude-agent";
import { saveConfig, type CliConfig } from "../config/config";
import { closestEffort, effortKey, isEffort, type Effort, type Provider, type ProviderModel } from "../providers/providers";
import { dim, info } from "./screen";

/** The provider, model and effort that the engine runs with. */
export class ModelState {
  readonly providers: Provider[];
  provider: Provider;
  /** The model list loads on the first /model or /effort; the hints use it after that. */
  models: ProviderModel[] = [];
  /** Saved effort per model (config.efforts); a model without an entry runs at its default. */
  readonly efforts: Record<string, Effort>;
  private readonly engine: AgentSdkEngine;
  private hintsLoading: Promise<unknown> | undefined;

  constructor(engine: AgentSdkEngine, providers: Provider[], config: CliConfig) {
    this.engine = engine;
    this.providers = providers;
    this.provider = providers.find((p) => p.id === config.provider) ?? providers[0]!;
    this.efforts = Object.fromEntries(Object.entries(config.efforts ?? {}).filter(([, v]) => isEffort(v))) as Record<string, Effort>;
    engine.effort = this.efforts[effortKey(this.provider.id, engine.model)];
  }

  async load(): Promise<ProviderModel[]> {
    const state = await this.provider.load().catch(() => undefined);
    if (state?.kind === "ready") this.models = state.models;
    return this.models;
  }

  /** Starts the model list load once, for the hints. */
  loadForHints() {
    this.hintsLoading ??= this.load();
  }

  /** The next hint load gets the list again (after a provider or key change). */
  resetHints() {
    this.hintsLoading = undefined;
  }

  name = () => this.engine.model ?? "default";

  find(list: ProviderModel[]) {
    return list.find((m) => m.value === this.name() || m.id === this.name());
  }

  saveEffort(effort: Effort | undefined) {
    this.engine.effort = effort;
    const key = effortKey(this.provider.id, this.engine.model);
    if (effort) this.efforts[key] = effort;
    else delete this.efforts[key];
    saveConfig({ efforts: this.efforts });
  }

  show() {
    console.log(info("model", `${this.provider.id} / ${this.name()}${this.engine.effort ? ` · effort ${this.engine.effort}` : ""}`));
  }

  /** "default" means no model option, so the provider picks. */
  set(value: string, providerId = this.provider.id) {
    this.provider = this.providers.find((p) => p.id === providerId) ?? this.provider;
    this.engine.model = value === "default" ? undefined : value;
    saveConfig({ provider: this.provider.id, model: this.engine.model });
  }

  /** The saved effort of the current model, moved to a level the model supports now. */
  async restoreEffort(): Promise<Effort | undefined> {
    const wanted = this.efforts[effortKey(this.provider.id, this.engine.model)];
    if (!wanted) return undefined;
    const m = this.find(await this.load());
    if (!m) return wanted; // No model data (no key, or the load failed): keep the saved level.
    const effort = closestEffort(wanted, m.effort ?? []);
    if (effort !== wanted) console.log(dim(`${this.name()} does not support effort ${wanted}; using ${effort ?? "the model default"}`));
    return effort;
  }
}
