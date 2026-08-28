import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
    // NOTE: This runs only for the Vite dev server / build on the build machine.
    // `server.proxy` is dev-only and is NOT part of the built output, so it has
    // no effect on the Azure App Service BFF.
    const env = loadEnv(mode, process.cwd(), "");

    const aguiProxyTarget = env.VITE_AGUI_PROXY_TARGET?.trim();
    const uploadProxyTarget = env.VITE_UPLOAD_PROXY_TARGET?.trim();

    const proxyRules: Record<string, any> = {};
    if (aguiProxyTarget) {
        proxyRules["/oexcelerate"] = {
            target: aguiProxyTarget,
            changeOrigin: true,
            secure: true,
            configure: (proxy) => {
                proxy.on("proxyReq", (proxyReq) => {
                    proxyReq.setHeader("origin", aguiProxyTarget);
                });
            },
        };
    }
    if (uploadProxyTarget) {
        proxyRules["/upload"] = {
            target: uploadProxyTarget,
            changeOrigin: true,
            secure: true,
        };
    }

    return {
        plugins: [react()],
        server: {
            port: 3000,
            proxy: Object.keys(proxyRules).length > 0 ? proxyRules : undefined,
        },
    };
});
