import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { sharedConfig } from "../vite-shared.ts";

export default defineConfig(sharedConfig(svelte(), 5300, ["svelte"]));
