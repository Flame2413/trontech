import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/trontech/', // for GitHub Pages project page
  plugins: [react()],
})

