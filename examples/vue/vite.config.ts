import vue from '@vitejs/plugin-vue'
import { apiPlugin } from 'example-api/vite'
import { defineConfig } from 'vite'

export default defineConfig({ plugins: [vue(), apiPlugin()] })
