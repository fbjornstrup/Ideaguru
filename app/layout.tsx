import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { AppProviders } from "@/components/app-providers";
import { ServiceWorker } from "@/components/service-worker";
import { AUTH_MODE } from "@/lib/auth/mode";
import "./globals.css";

export const metadata: Metadata = {
  title: "Ideaguru",
  description: "One button. Speak, and your thoughts sort themselves.",
  applicationName: "Ideaguru",
  appleWebApp: { capable: true, title: "Ideaguru", statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#e7e1d5" },
    { media: "(prefers-color-scheme: dark)", color: "#1f1d1a" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const app = (
    <AppProviders>
      <ServiceWorker />
      {children}
    </AppProviders>
  );
  return (
    <html lang="en">
      <body>
        {AUTH_MODE === "clerk" ? (
          <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up" afterSignOutUrl="/sign-in">
            {app}
          </ClerkProvider>
        ) : (
          app
        )}
      </body>
    </html>
  );
}
