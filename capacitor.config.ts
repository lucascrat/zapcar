import { CapacitorConfig } from '@capacitor/cli';

// Live reload no celular durante o desenvolvimento:
//   $env:CAP_LIVE_URL='http://<ip-do-pc>:3000'; npx cap sync android
// Sem a variável, o app usa os arquivos de dist/ normalmente (build de loja).
const liveUrl = process.env.CAP_LIVE_URL;

const config: CapacitorConfig = {
    appId: 'br.com.client.chegoja',
    appName: 'chegoja',
    webDir: 'dist',
    // Exigido pelo rastreamento em segundo plano: sem isto, as posições param
    // de chegar depois de ~5 min com o app fora da tela.
    android: { useLegacyBridge: true },
    server: liveUrl
        ? { url: liveUrl, cleartext: true, androidScheme: 'https' }
        : { androidScheme: 'https' }
};

export default config;
