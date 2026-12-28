import react from '@vitejs/plugin-react'
import { apiPlugin } from 'example-api/vite'
import { defineConfig } from 'vite'

export default defineConfig({ plugins: [react(), apiPlugin()] })
