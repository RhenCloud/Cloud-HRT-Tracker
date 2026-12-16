import { RuntimeConfig as UserRuntimeConfig } from 'nuxt/schema'
interface SharedRuntimeConfig {
  appSecret: string,
  app: {
    buildId: string,
    baseURL: string,
    buildAssetsDir: string,
    cdnURL: string,
  },
  icon: {
    serverKnownCssClasses: Array<any>,
  },
}
interface SharedPublicRuntimeConfig {
  colorMode: {
    cookieAttrs?: any,
  },
}
declare module 'nuxt/schema' {
  interface RuntimeConfig extends SharedRuntimeConfig {}
  interface PublicRuntimeConfig extends SharedPublicRuntimeConfig {}
}
declare module '@nuxt/schema' {
  interface RuntimeConfig extends SharedRuntimeConfig {}
  interface PublicRuntimeConfig extends SharedPublicRuntimeConfig {}
}
declare module 'vue' {
        interface ComponentCustomProperties {
          $config: UserRuntimeConfig
        }
      }