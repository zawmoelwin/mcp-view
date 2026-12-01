import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { sharedConfig } from "../vite-shared.ts";

export default defineConfig(sharedConfig(react(), 5199, ["react", "react-dom"]));
