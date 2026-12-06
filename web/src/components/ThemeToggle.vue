<script setup lang="ts">
import { theme, toggleTheme } from '../utils/theme'

const label = () => (theme.value === 'dark' ? '切换到浅色主题' : '切换到深色主题')
</script>

<template>
  <button
    class="ghost theme-toggle"
    type="button"
    :title="label()"
    :aria-label="label()"
    @click="toggleTheme"
  >
    {{ theme === 'dark' ? '☀' : '☾' }}
  </button>
</template>

<style scoped>
.theme-toggle {
  width: 32px;
  height: 32px;
  padding: 0;
  display: grid;
  place-items: center;
  font-size: 15px;
  line-height: 1;
  border-radius: 999px;
  flex: 0 0 auto;
}
</style>
