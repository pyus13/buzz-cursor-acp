// Model and Thinking pickers, as Buzz's own harnesses list them: the default
// first, then each model; a model's own thinking levels, Automatic first.
import { contextLabel, effortLabel, nearestLevel } from "../acp/protocol.js";
import { CursorLogoIcon } from "./icons.jsx";
import { h, useEffect, useSyncExternalStore } from "./react.js";
import { Select } from "./select.jsx";
import { services } from "./services.js";

const subscribe = (listener) => services.runtime.subscribe(listener);
const catalogNow = () => services.runtime.catalog.snapshot();
const defaultsNow = () => services.runtime.defaults.snapshot();

/** What Cursor offers, read once and kept: never "Loading" twice. */
export function useCatalog() {
  const state = useSyncExternalStore(subscribe, catalogNow);
  useEffect(() => {
    void services.runtime.catalog.ensure();
  }, []);
  return { ...state, retry: () => void services.runtime.catalog.check() };
}

export const useDefaults = () => useSyncExternalStore(subscribe, defaultsNow);

/** Cursor's mark beside each model. Made when rendered: nothing runs at load. */
const logo = () => <CursorLogoIcon size={20} />;

/** The model choices, with `""` for "the default": this device's default
 * model if one is set, else Cursor's own (Auto). */
export function modelChoices(catalog, defaults, value, { providerDefaultOnly = false } = {}) {
  const fallback = catalog.models.find((model) => model.id === catalog.default);
  const providerDefault = fallback?.label || "Cursor default";
  const preferred = !providerDefaultOnly && defaults.model && catalog.models.find((model) => model.id === defaults.model);
  const defaultName = preferred?.label || (defaults.model && !providerDefaultOnly ? defaults.model : providerDefault);
  const listed = catalog.models.filter(
    (model) => providerDefaultOnly || model.id !== (defaults.model || catalog.default) || model.id === value,
  );
  const options = [
    {
      value: "",
      label: providerDefaultOnly ? providerDefault : `${defaultName} · Default`,
      description: providerDefaultOnly ? "Use Cursor default" : "Following the provider's model default",
      leading: logo(),
    },
    ...listed.map((model) => ({ value: model.id, label: model.label, description: model.description, leading: logo() })),
  ];
  if (value && !catalog.loading && !listed.some((model) => model.id === value) && !(preferred && value === defaults.model))
    options.push({ value, label: value, description: "Unavailable model", leading: logo() });
  const chosen = options.find((option) => option.value === value) ?? options[0];
  return {
    options,
    valueLabel:
      catalog.loading && !catalog.models.length
        ? "Loading models…"
        : catalog.signedOut && !catalog.models.length
          ? "Not signed in"
          : value
            ? chosen.label
            : providerDefaultOnly
              ? providerDefault
              : defaultName,
    valueSuffix: !value && !providerDefaultOnly && !catalog.loading && catalog.models.length ? " · Default" : undefined,
    valueTitle: chosen.label,
  };
}

/** The thinking levels a model takes; `""` follows the default model. */
export const effortsOf = (catalog, defaults, model) =>
  catalog.models.find((entry) => entry.id === (model || defaults.model || catalog.default))?.efforts ?? [];

export function thinkingChoices(catalog, defaults, current) {
  const efforts = effortsOf(catalog, defaults, current.model);
  return [
    { value: "", label: "Automatic · Default" },
    ...(current.effort && !efforts.some((level) => level.id === current.effort)
      ? [{ value: current.effort, label: catalog.models.length ? `${effortLabel(current.effort)} (unavailable)` : effortLabel(current.effort) }]
      : []),
    ...efforts.map((level) => ({ value: level.id, label: level.label || effortLabel(level.id) })),
  ];
}

/** A thinking level, moved to the nearest one `model` takes, or "" (its
 * default) when it takes none. */
export const carriedEffort = (catalog, defaults, model, effort) =>
  !effort || !catalog.models.length ? effort : (nearestLevel(effortsOf(catalog, defaults, model), effort)?.id ?? "");

/** A model change moves the thinking level to the new model's nearest, so
 * it keeps thinking about as much. */
export const withModel = (catalog, defaults, current, model) => ({
  ...current,
  model,
  effort: carriedEffort(catalog, defaults, model, current.effort),
});

export function ModelSelect({ catalog, current, onChange, disabled, variant, appearance = "outlined", align }) {
  const defaults = useDefaults();
  const choice = modelChoices(catalog, defaults, current.model);
  return (
    <Select
      label="Model"
      value={current.model}
      options={choice.options}
      valueLabel={choice.valueLabel}
      valueSuffix={choice.valueSuffix}
      valueTitle={choice.valueTitle}
      leading={logo()}
      variant={variant}
      appearance={appearance}
      size={appearance === "glass-ghost" ? "xs" : undefined}
      align={align}
      disabled={disabled || !catalog.models.length}
      onValueChange={(model) => onChange(withModel(catalog, defaults, current, model))}
    />
  );
}

/** The catalog entry a config runs on: its own model, else the default. */
const entryOf = (catalog, defaults, model) =>
  catalog.models.find((entry) => entry.id === (model || defaults.model || catalog.default));

/** Context: the model's default window, or its largest. Shown only for a
 * model that offers more than one. */
export function ContextSelect({ catalog, current, onChange, disabled, variant }) {
  const defaults = useDefaults();
  const context = entryOf(catalog, defaults, current.model)?.context;
  if (!context?.max || context.max === context.default) return null;
  return (
    <Select
      label="Context"
      value={current.context}
      options={[
        { value: "", label: `${contextLabel(context.default)} · Default`, description: "Faster, smaller requests. Cursor summarizes a session when it fills." },
        { value: "max", label: contextLabel(context.max), description: "Keeps more history. Each request is bigger, slower and uses more." },
      ]}
      variant={variant}
      disabled={disabled}
      onValueChange={(value) => onChange({ ...current, context: value === "max" ? "max" : "" })}
    />
  );
}

/** Fast: Cursor's faster capacity, for a model that offers it. */
export function FastSelect({ catalog, current, onChange, disabled, variant }) {
  const defaults = useDefaults();
  const fast = entryOf(catalog, defaults, current.model)?.fast;
  if (!fast) return null;
  const own = fast.default === "true" ? "On" : "Off";
  return (
    <Select
      label="Fast"
      value={current.fast}
      options={[
        { value: "", label: `${own} · Default` },
        { value: "on", label: "On", description: "Quicker replies; uses your Cursor usage faster." },
        { value: "off", label: "Off" },
      ]}
      variant={variant}
      disabled={disabled}
      onValueChange={(value) => onChange({ ...current, fast: value === "on" || value === "off" ? value : "" })}
    />
  );
}

export function ThinkingSelect({ catalog, current, onChange, disabled, variant }) {
  const defaults = useDefaults();
  return (
    <Select
      label="Thinking"
      value={current.effort}
      options={thinkingChoices(catalog, defaults, current)}
      valueLabel={current.effort ? undefined : "Automatic"}
      valueSuffix={current.effort ? undefined : " · Default"}
      variant={variant}
      disabled={disabled || !catalog.models.length}
      onValueChange={(effort) => onChange({ ...current, effort })}
    />
  );
}
