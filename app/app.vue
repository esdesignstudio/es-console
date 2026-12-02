<template>
  <UApp :locale="zh_tw">
    <NuxtLoadingIndicator />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <AppConfirmDialog />
  </UApp>
</template>

<script setup lang="ts">
import { zh_tw } from '@nuxt/ui/locale'

useHead({ title: 'ES Console' })
</script>
