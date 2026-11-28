import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { sharedConfig } from "../vite-shared.ts";

export default defineConfig(sharedConfig(vue(), 5200, ["vue"]));
