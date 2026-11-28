import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
    appId: 'br.com.movebrasil.app',
    appName: 'movebrasil',
    webDir: 'dist',
    server: {
        androidScheme: 'https'
    }
};

export default config;
