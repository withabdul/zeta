import { saveConfig, type CliConfig, type RoleModel } from "@zeta/config";
import type { Completer, Engine } from "@zeta/core";
import { closestEffort, effortKey, isEffort, ROLES, type Effort, type ModelRole, type Provider, type ProviderModel } from "../providers/providers";
import type { Current } from "../views/model-picker";
import { dim, info } from "./screen";

type OtherRole = Exclude<ModelRole, "default">;

/** What the CLI needs of an engine: AgentSdkEngine (Anthropic) or ZetaEngine (Alibaba). */
export type CliEngine = Engine &
  Completer & {
    /** Undefined = the provider default. */
    model: string | undefined;
    effort: string | undefined;
    timeZone: string | undefined;
  };

/** The provider, model and effort that the engine runs with, and the models of the other roles. */
export class ModelState {
  readonly providers: Provider[];
  provider: Provider;
  /** The model list loads on the first /model or /effort; the hints use it after that. */
  models: ProviderModel[] = [];
  /** Saved effort per model (config.efforts); a model without an entry runs at its default. */
  readonly efforts: Record<string, Effort>;
  /** Model of smol. A missing role uses the default model. */
  readonly roles: Partial<Record<OtherRole, RoleModel>>;
  private hintsLoading: Promise<unknown> | undefined;

  /**
   * engineOf gives the engine of a provider. onSwitch runs after a change of the default provider:
   * the engines keep history in different forms, so the session starts again.
   */
  constructor(
    readonly engineOf: (providerId: string) => CliEngine,
    providers: Provider[],
    config: CliConfig,
    private readonly onSwitch: () => void = () => {},
  ) {
    this.providers = providers;
    this.provider = providers.find((p) => p.id === config.provider) ?? providers[0]!;
    this.efforts = Object.fromEntries(Object.entries(config.efforts ?? {}).filter(([, v]) => isEffort(v))) as Record<string, Effort>;
    this.roles = { ...config.roles };
    this.engine.effort = this.efforts[effortKey(this.provider.id, this.engine.model)];
  }

  /** The engine of the default provider. */
  get engine(): CliEngine {
    return this.engineOf(this.provider.id);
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

  /** The effort of the engine of the default model. */
  effort(): Effort | undefined {
    const e = this.engine.effort;
    return e && isEffort(e) ? e : undefined;
  }

  /** The model a role runs with. Undefined model = the provider default. An unset role uses the default role. */
  role(role: ModelRole): { provider: string; model: string | undefined; effort: Effort | undefined } {
    const own = role === "default" ? undefined : this.roles[role];
    if (!own) return { provider: this.provider.id, model: this.engine.model, effort: this.effort() };
    const model = own.model === "default" ? undefined : own.model;
    return { provider: own.provider, model, effort: this.efforts[effortKey(own.provider, model)] };
  }

  /** The roles for the picker: default, and the other roles that are set. */
  pickerRoles(): Partial<Record<ModelRole, Current>> {
    const out: Partial<Record<ModelRole, Current>> = {};
    for (const r of ROLES) if (r === "default" || this.roles[r]) out[r] = this.role(r);
    return out;
  }

  saveEffort(effort: Effort | undefined) {
    this.engine.effort = effort;
    this.saveEffortFor(this.provider.id, this.engine.model, effort);
  }

  saveEffortFor(provider: string, model: string | undefined, effort: Effort | undefined) {
    const key = effortKey(provider, model);
    if (effort) this.efforts[key] = effort;
    else delete this.efforts[key];
    saveConfig({ efforts: this.efforts });
  }

  show() {
    console.log(info("model", `${this.provider.id} / ${this.name()}${this.engine.effort ? ` · effort ${this.engine.effort}` : ""}`));
    for (const r of ROLES) {
      const own = r === "default" ? undefined : this.roles[r];
      if (!own) continue;
      const { effort } = this.role(r);
      console.log(info(r, `${own.provider} / ${own.model}${effort ? ` · effort ${effort}` : ""}`));
    }
  }

  /** "default" means no model option, so the provider picks. */
  set(value: string, providerId = this.provider.id) {
    const before = this.provider;
    this.provider = this.providers.find((p) => p.id === providerId) ?? this.provider;
    this.engine.model = value === "default" ? undefined : value;
    saveConfig({ provider: this.provider.id, model: this.engine.model });
    if (this.provider !== before) {
      this.engine.effort = this.efforts[effortKey(this.provider.id, this.engine.model)];
      this.models = [];
      this.resetHints();
      this.onSwitch();
    }
  }

  /** Sets the model of a role. The default role is the engine's model. */
  setRole(role: ModelRole, value: string, providerId: string, effort: Effort | undefined) {
    if (role === "default") {
      this.set(value, providerId);
      return this.saveEffort(effort);
    }
    this.roles[role] = { provider: providerId, model: value };
    saveConfig({ roles: this.roles });
    this.saveEffortFor(providerId, value === "default" ? undefined : value, effort);
  }

  /** The role uses the default model again. */
  clearRole(role: OtherRole) {
    delete this.roles[role];
    saveConfig({ roles: this.roles });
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
