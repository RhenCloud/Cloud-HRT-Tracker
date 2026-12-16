
import type { AppConfigInput, CustomAppConfig } from 'nuxt/schema'
import type { Defu } from 'defu'


declare global {
  const defineAppConfig: <C extends AppConfigInput> (config: C) => C
}

declare const inlineConfig = {
  "nuxt": {},
  "ui": {
    "colors": {
      "primary": "",
      "secondary": "",
      "success": "",
      "info": "",
      "warning": "",
      "error": "",
      "neutral": ""
    },
    "icons": {
      "arrowDown": "",
      "arrowLeft": "",
      "arrowRight": "",
      "arrowUp": "",
      "caution": "",
      "check": "",
      "chevronDoubleLeft": "",
      "chevronDoubleRight": "",
      "chevronDown": "",
      "chevronLeft": "",
      "chevronRight": "",
      "chevronUp": "",
      "close": "",
      "copy": "",
      "copyCheck": "",
      "dark": "",
      "drag": "",
      "edit": "",
      "ellipsis": "",
      "error": "",
      "external": "",
      "eye": "",
      "eyeOff": "",
      "file": "",
      "folder": "",
      "folderOpen": "",
      "hash": "",
      "info": "",
      "light": "",
      "loading": "",
      "menu": "",
      "minus": "",
      "panelClose": "",
      "panelOpen": "",
      "plus": "",
      "reload": "",
      "search": "",
      "stop": "",
      "star": "",
      "success": "",
      "system": "",
      "tip": "",
      "trash": "",
      "upload": "",
      "warning": ""
    },
    "tv": {
      "twMergeConfig": {}
    }
  },
  "icon": {
    "provider": "",
    "class": "",
    "aliases": {},
    "iconifyApiEndpoint": "",
    "localApiEndpoint": "",
    "fallbackToApi": false,
    "cssSelectorPrefix": "",
    "cssWherePseudo": false,
    "cssLayer": "",
    "mode": "",
    "attrs": {
      "aria-hidden": false
    },
    "collections": [
      ""
    ],
    "fetchTimeout": 0
  }
}
type ResolvedAppConfig = Defu<typeof inlineConfig, []>
type IsAny<T> = 0 extends 1 & T ? true : false

type IsMergeable<T> = T extends readonly any[] | ((...args: any[]) => any) ? false : T extends Record<string, any> ? true : false

type MergedAppConfig<Resolved extends Record<string, unknown>, Custom extends Record<string, unknown>> = {
  [K in keyof (Resolved & Custom)]: K extends keyof Custom
    ? unknown extends Custom[K]
      ? Resolved[K]
      : IsAny<Custom[K]> extends true
        ? Resolved[K]
        : IsMergeable<Custom[K]> extends true
            ? IsMergeable<Resolved[K]> extends true
              ? MergedAppConfig<Resolved[K], Custom[K]>
              : Exclude<Custom[K], undefined>
            : Exclude<Custom[K], undefined>
    : Resolved[K]
}

declare module 'nuxt/schema' {
  interface AppConfig extends MergedAppConfig<ResolvedAppConfig, CustomAppConfig> { }
}
declare module '@nuxt/schema' {
  interface AppConfig extends MergedAppConfig<ResolvedAppConfig, CustomAppConfig> { }
}
