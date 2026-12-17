<script setup lang="ts">
// The whole application lives behind one layout; the layout owns chrome
// (navigation, theme), pages own content. `useHead` here is the only place
// that knows the product name — pages set their own titles through the same
// composable.
const { t } = useI18n();

useHead({
    titleTemplate: (title) => (title ? `${title} · ${t('app.name')}` : t('app.name')),
});
</script>

<template>
    <UApp>
        <NuxtLayout>
            <NuxtPage />
        </NuxtLayout>
    </UApp>
</template>
