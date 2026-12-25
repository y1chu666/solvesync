import tailwind from "@tailwindcss/vite";
export default {
  plugins: [tailwind()],
  build: {
    outDir: "../../web/admin",
    emptyOutDir: true,
    rollupOptions: {
      input: "main.tsx",
      output: { entryFileNames: "app.js", assetFileNames: "[name][extname]" },
    },
  },
};
