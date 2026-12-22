/**
 * The site's tokens, copied from the app (frontend/src/design/tokens: brand.ts, groups.ts,
 * memories.ts). This file is their one definition: components use the utilities and
 * src/styles/global.css reads the same values through theme().
 *
 * @type {import('tailwindcss').Config}
 */
export default {
  content: ['./src/**/*.{astro,html,js,ts}'],
  theme: {
    extend: {
      colors: {
        /** The Memories paper: the page ground everywhere except the night band. */
        paper: '#fffdf8',
        'paper-line': 'rgba(120, 96, 64, 0.14)',
        ink: {
          100: '#e9eef7',
          200: '#d5deee',
          600: '#63769a',
          700: '#4d5e7d',
          900: '#293345',
        },
        night: {
          DEFAULT: '#141b33',
          low: '#293345',
          ink: '#cfe6ff',
        },
        /** The ON AIR lamp: a dot on the night band, never text. */
        'on-air': '#ff6b47',
        /** Group colours: identity marks only (a dot, or the name in its text-safe colour). */
        group: {
          nogizaka: '#7f1083',
          sakurazaka: '#f19db5',
          'sakurazaka-text': '#c84575',
          hinatazaka: '#7cc7e8',
          'hinatazaka-text': '#0d7aab',
          yodel: '#6060e0',
        },
      },
      backgroundImage: {
        aurora: 'linear-gradient(120deg, #cfe6ff 0%, #e3dcff 38%, #ffdcea 72%, #fff0dc 100%)',
        night: 'linear-gradient(180deg, #141b33 0%, #293345 100%)',
        /** The paper wash: the aurora sky blended toward lavender, at the upper right. */
        wash: 'radial-gradient(900px 600px at 100% 0%, #d5e3ff, transparent 60%)',
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
        display: ['var(--font-serif)'],
      },
      fontSize: {
        eyebrow: ['12px', { lineHeight: '1.4', letterSpacing: '0.32em' }],
        body: ['16px', { lineHeight: '28px' }],
        small: ['14px', { lineHeight: '22px' }],
        chapter: ['clamp(30px, 4.2vw, 40px)', { lineHeight: '1.1' }],
        hero: ['clamp(38px, 5.6vw, 72px)', { lineHeight: '1.05' }],
        figure: ['clamp(84px, 11vw, 112px)', { lineHeight: '0.9' }],
      },
      borderRadius: {
        button: '12px',
        card: '16px',
        window: '14px',
      },
      boxShadow: {
        window: '0 12px 40px rgba(15, 23, 42, 0.12)',
        card: '0 2px 8px rgba(15, 23, 42, 0.08)',
      },
      maxWidth: {
        sheet: '1120px',
      },
    },
  },
  plugins: [],
};
