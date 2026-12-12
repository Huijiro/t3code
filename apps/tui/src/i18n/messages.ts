import { resolveLocale } from "@t3tools/client-runtime/locales";
import { initializeGT, setLocale } from "gt-i18n";

import gtConfig from "../../gt.config.json" with { type: "json" };

// Sets GT up for the TUI. Copy imports `t`, `msg` and `m` straight from gt-i18n, never through
// here: `gt generate` only finds messages whose functions come from a GT package. `t` renders in
// the active language when called, and the TUI draws every frame anew, so copy needs no hooks.

const DEFAULT_LOCALE = gtConfig.defaultLocale;
export const SUPPORTED_LOCALES: ReadonlyArray<string> = [DEFAULT_LOCALE, ...gtConfig.locales];

type Catalog = () => Promise<{ readonly default: Record<string, unknown> }>;
/**
 * The TUI's own copy, then apps/mobile's catalog for the shared packages' copy, which apps/mobile
 * already scans and translates. English is the source and loads nothing.
 */
const CATALOGS: Readonly<Record<string, readonly [Catalog, Catalog]>> = {
  de: [
    () => import("./translations/de.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/de.json", { with: { type: "json" } }),
  ],
  es: [
    () => import("./translations/es.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/es.json", { with: { type: "json" } }),
  ],
  fr: [
    () => import("./translations/fr.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/fr.json", { with: { type: "json" } }),
  ],
  ja: [
    () => import("./translations/ja.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/ja.json", { with: { type: "json" } }),
  ],
  ko: [
    () => import("./translations/ko.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/ko.json", { with: { type: "json" } }),
  ],
  pl: [
    () => import("./translations/pl.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/pl.json", { with: { type: "json" } }),
  ],
  "pt-BR": [
    () => import("./translations/pt-BR.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/pt-BR.json", { with: { type: "json" } }),
  ],
  ru: [
    () => import("./translations/ru.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/ru.json", { with: { type: "json" } }),
  ],
  sv: [
    () => import("./translations/sv.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/sv.json", { with: { type: "json" } }),
  ],
  zh: [
    () => import("./translations/zh.json", { with: { type: "json" } }),
    () => import("../../../mobile/src/i18n/translations/zh.json", { with: { type: "json" } }),
  ],
};

void initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations: async (locale) => {
    const pair = CATALOGS[locale];
    if (!pair) return {};
    const [own, shared] = await Promise.all([pair[0](), pair[1]()]);
    return { ...shared.default, ...own.default };
  },
});

/** The terminal's languages, best first, from the variables a POSIX shell sets. */
function systemLanguages(): ReadonlyArray<string> {
  const env = process.env;
  const tags = [env.LC_ALL, env.LC_MESSAGES, ...(env.LANGUAGE ?? "").split(":"), env.LANG].filter(
    (tag): tag is string => !!tag && tag !== "C" && tag !== "POSIX",
  );
  // "pt_BR.UTF-8@euro" is pt-BR.
  return tags.map((tag) => tag.replace(/[.@].*$/, "").replace("_", "-"));
}

/** Shows the TUI in `language`, a locale or "system"; resolves once its catalog is in. */
export function applyLanguage(language: string) {
  return setLocale(resolveLocale(language, systemLanguages(), SUPPORTED_LOCALES, DEFAULT_LOCALE));
}
