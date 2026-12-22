export type LocaleMessage = string | ({ other: string } & Partial<Record<'zero'|'one'|'two'|'few'|'many',string>>);
export type DisplayFields = { name?:string; description?:string };
export type SettingText = {label?:string; help?:string; placeholder?:string; enumLabels?:Record<string,string>; itemEnumLabels?:Record<string,string>};
export type LocaleCatalog = Readonly<{language:string; sourceVersion:string; messages:Readonly<Record<string,LocaleMessage>>;
  display?:DisplayFields & {apps?:Record<string,DisplayFields>; settings?:Record<string,SettingText>; tools?:Record<string,string>}}>;
export function canonicalLocale(input: unknown): string | undefined;
export function localeCandidates(input: unknown): string[];
export function selectExtensionLocale(input: {preference?:string; hostLocale?:string; browserLocale?:string; defaultLocale:string}): string | undefined;
export function appTranslations<C extends Record<string, LocaleCatalog> & { en: LocaleCatalog }>(catalogs:C): {
  language(hostLocale?:string):string;
  textFor(locale:string):(key:Extract<keyof C["en"]["messages"],string>, args?:Readonly<Record<string,string|number>>)=>string;
};
export function parseLocaleCatalog(text: string, options?: {language?:string; sourceVersion?:string; defaults?:LocaleCatalog['messages']}): LocaleCatalog;
export function parsePackageDisplay(text: string, language: string): LocaleCatalog['display'];
export function createLocaleText(input: {locale:string; defaults:LocaleCatalog; packaged?:Readonly<Record<string,LocaleCatalog>>;
  supplements?:Readonly<Record<string,LocaleCatalog>>}): (key:string,args?:Readonly<Record<string,string|number>>) => string;
export function prepareLocaleSupplement(input: {language:string; defaults:LocaleCatalog; packaged?:LocaleCatalog; supplement?:LocaleCatalog}):
  {systemPrompt:string; prompt:string; accept(output:unknown):LocaleCatalog} | undefined;
