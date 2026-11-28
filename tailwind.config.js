/** @type {import('tailwindcss').Config} */
export default {
    content: [
        "./index.html",
        "./*.{tsx,ts,jsx,js}",
        "./components/**/*.{js,ts,jsx,tsx}",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            fontFamily: {
                sans: ['Inter', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica', 'Arial', 'sans-serif'],
            },
            colors: {
                'whatsapp-green': '#009C3B',
                'whatsapp-dark': '#111b21',
                'whatsapp-panel': '#202c33',
                'whatsapp-incoming': '#202c33',
                'whatsapp-outgoing': '#005c4b',
                'app-bg': '#111b21',
                // Acento único da UI (CTAs, seleção, destaques) - separado das
                // cores semânticas (verde=sucesso/online, vermelho=perigo).
                // MoveBrasil: acento verde-bandeira (CTAs, seleção, destaques).
                accent: {
                    50: '#E6F7EC',
                    100: '#C2EBD0',
                    200: '#8FDBA9',
                    300: '#57C97E',
                    400: '#22B85A',
                    500: '#00A845',
                    600: '#009C3B',
                    700: '#007A2E',
                    800: '#005C23',
                    900: '#003D17',
                    DEFAULT: '#00A845',
                    ink: '#FFFFFF',
                },
                // Cor da marca MoveBrasil - amarelo-bandeira. Claro o bastante
                // para texto escuro (gray-900) permanecer legível sobre brand-400.
                brand: {
                    50: '#FFFCE5',
                    100: '#FFF7B8',
                    200: '#FFF07A',
                    300: '#FFE83D',
                    400: '#FFDF00',
                    500: '#F2C900',
                    600: '#CCA600',
                    700: '#997D00',
                    800: '#665300',
                    900: '#3D3200',
                    DEFAULT: '#FFDF00',
                    ink: '#1A1600',
                },
                // Azul da bandeira (apoio)
                'brasil-blue': '#002776',
            },
            gridTemplateColumns: {
                '15': 'repeat(15, minmax(0, 1fr))',
            },
            spacing: {
                'safe': 'env(safe-area-inset-bottom)',
            },
            animation: {
                'slide-up-mobile': 'slideUpMobile 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards',
                'fade-in': 'fadeIn 0.3s ease-out forwards',
                'marquee': 'marquee 25s linear infinite',
                'shimmer': 'shimmer 2s linear infinite',
            },
            keyframes: {
                slideUpMobile: {
                    '0%': { transform: 'translateY(100%)' },
                    '100%': { transform: 'translateY(0)' },
                },
                fadeIn: {
                    '0%': { opacity: '0', transform: 'scale(0.95)' },
                    '100%': { opacity: '1', transform: 'scale(1)' },
                },
                marquee: {
                    '0%': { transform: 'translateX(100%)' },
                    '100%': { transform: 'translateX(-100%)' }
                },
                shimmer: {
                    '0%': { backgroundPosition: '-1000px 0' },
                    '100%': { backgroundPosition: '1000px 0' }
                }
            }
        }
    },
    plugins: [],
}
