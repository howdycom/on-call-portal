import path from 'node:path'
import type { NextConfig } from 'next'

const config: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  output: process.env.PORTAL_IMAGE ? 'standalone' : undefined,
  turbopack: { root: path.resolve(import.meta.dirname) },
}

export default config
