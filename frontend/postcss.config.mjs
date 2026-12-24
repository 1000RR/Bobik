/** @type {import('postcss-load-config').Config} */
const config = {
  plugins: {
    "tailwindcss/nesting": {}, //flattens nested rules, which Safari skips before iOS 16.5
    tailwindcss: {},
  },
};

export default config;
