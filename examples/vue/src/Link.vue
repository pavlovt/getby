<script setup lang="ts">
import { go } from './router.ts'

defineProps<{ href: string }>()
</script>

<template>
  <a :href="href" @click.prevent="go(href)"><slot /></a>
</template>
