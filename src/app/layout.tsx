import type { Metadata, Viewport } from "next";
import { PwaRegister } from "@/components/pwa-register";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mis Finanzas | Tus cuentas claras",
  description: "Tus finanzas personales y compartidas, claras y bajo control.",
  appleWebApp: { capable: true, title: "Finanzas", statusBarStyle: "black" },
};

// Sin límites de escala: agrandar con los dedos debe seguir funcionando.
export const viewport: Viewport = { themeColor: "#0d0f0d" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es" className="h-full antialiased">
      <body className="min-h-full">
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
