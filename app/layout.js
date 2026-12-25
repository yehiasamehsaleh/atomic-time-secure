import Script from 'next/script';
import './globals.css';

export const metadata = {
  title: 'Atomic Time Secure',
  description: 'Authenticated time from atomic-clock-backed servers over Network Time Security.',
};

export const viewport = { themeColor: '#10201c' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <Script src="/error-reporter.js" strategy="beforeInteractive" />
        {children}
      </body>
    </html>
  );
}
