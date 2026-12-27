import { defineConfig } from "blume";

export default defineConfig({
  title: "SDB – Static Database Builder",
  description: "Build search indexes from tables and generate typed search functions for your app",
  logo: "/sdb.svg",
  theme: { accent: "#4323ae" },
  i18n: {
    defaultLocale: "en",
    locales: [
      { code: "en", label: "English" },
      { code: "ja", label: "日本語" },
    ],
  },
  seo: { og: { fonts: ["Noto Sans JP"] } },
  content: { root: "../docs" },
  deployment: { site: "https://sdb.staticdatabase.org" },
});
