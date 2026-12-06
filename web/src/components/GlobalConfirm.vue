<script setup lang="ts">
import { useConfirmStore } from '../stores/confirm'
import ConfirmDialog from './ConfirmDialog.vue'

const confirm = useConfirmStore()
</script>

<template>
  <ConfirmDialog
    :open="confirm.open"
    :title="confirm.title"
    :message="confirm.message"
    :confirm-text="confirm.confirmText"
    @confirm="confirm.resolve(true)"
    @cancel="confirm.resolve(false)"
  />
</template>
