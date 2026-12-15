import { createFileRoute } from "@tanstack/react-router";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AboutDependencies } from "@/components/about/about-dependencies";
import { AboutGallery } from "@/components/about/about-gallery";
import { AboutProductCard } from "@/components/about/about-product-card";
import "@/components/about/about.css";
import { AboutCreatorCard } from "@/components/about/about-creator-card";
import { AboutWebsiteCard } from "@/components/about/about-website-card";
import { ConfettiOverlay } from "@/components/ConfettiOverlay";
import { SignatureOverlay } from "@/components/SignatureOverlay";
import { SettingsPageShell } from "@/components/settings/settings-page-shell";
import { useRouteScrollRestoration } from "@/hooks/useRouteScrollRestoration";
import { ipc } from "@/ipc/manager";

const EASTER_EGG_CLICKS = 7;
const AboutCrowd = lazy(() => import("@/components/about/about-crowd"));

function AboutSettingsPage() {
  const { t } = useTranslation();
  const [appVersion, setAppVersion] = useState("");
  const [confettiActive, setConfettiActive] = useState(false);
  const [signatureActive, setSignatureActive] = useState(false);
  const [easterEggFound, setEasterEggFound] = useState(false);
  const clickCountRef = useRef(0);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  useRouteScrollRestoration(scrollRef, { restoreReady: true });

  useEffect(() => {
    ipc.client.app.appVersion({}).then((v) => setAppVersion(v as string));
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleVersionClick = useCallback(() => {
    clickCountRef.current += 1;

    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      clickCountRef.current = 0;
    }, 1500);

    if (clickCountRef.current >= EASTER_EGG_CLICKS) {
      clickCountRef.current = 0;
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
      setEasterEggFound(true);
      setConfettiActive(true);
    }
  }, []);

  const handleConfettiMidpoint = useCallback(() => {
    setSignatureActive(true);
  }, []);

  const handleConfettiDone = useCallback(() => {
    setConfettiActive(false);
  }, []);

  const handleSignatureDone = useCallback(() => {
    setSignatureActive(false);
  }, []);

  return (
    <SettingsPageShell scrollRef={scrollRef} title={t("settingsAbout")}>
      <ConfettiOverlay
        active={confettiActive}
        onDone={handleConfettiDone}
        onMidpoint={handleConfettiMidpoint}
      />
      <SignatureOverlay active={signatureActive} onDone={handleSignatureDone} />

      <div className="mx-auto w-full min-w-0 max-w-[820px] space-y-6">
        <div className="about-intro">
          <div className="about-intro-grid">
            <AboutProductCard
              easterEggFound={easterEggFound}
              onVersionClick={handleVersionClick}
              version={appVersion}
            />
            <AboutCreatorCard />
            <AboutWebsiteCard />
          </div>
        </div>
        <AboutGallery />
        <AboutDependencies />
        <Suspense fallback={<div className="h-[220px]" />}>
          <AboutCrowd />
        </Suspense>
      </div>
    </SettingsPageShell>
  );
}

export const Route = createFileRoute("/settings/about")({
  component: AboutSettingsPage,
});
