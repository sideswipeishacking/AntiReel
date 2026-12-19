import { useCallback, useEffect, useRef, useState } from 'react';
import { ActionSheetIOS, Alert, BackHandler, Linking, Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import type {
  ShouldStartLoadRequest,
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
  WebViewNavigation,
  WebViewNavigationEvent,
  WebViewOpenWindowEvent,
  WebViewProgressEvent,
  WebViewRenderProcessGoneEvent,
} from 'react-native-webview/lib/WebViewTypes';

import { AntiReelVolume } from '../modules/antireel-volume';
import { BLOCKER_SCRIPT } from './blocker/blockerScript.generated';
import { FirstRunNotice } from './components/FirstRunNotice';
import { LinkPrompt } from './components/LinkPrompt';
import { ErrorPanel, HttpErrorBanner, type LoadFailure } from './components/StatusViews';
import { Toolbar } from './components/Toolbar';
import { hasSeenNotice, markNoticeSeen } from './firstRun';
import {
  type BlockReason,
  HOME_URL,
  buildNavigationScript,
  decideNavigation,
  isInstagramUrl,
  normalizeUserUrl,
} from './navigationPolicy';
import { colors } from './theme';

/**
 * react-native-webview passes any URL that does not match `originWhitelist` straight to
 * Linking.openURL, i.e. it would open Safari or other apps on its own. Matching everything routes
 * every URL to onShouldStartLoadWithRequest instead, where navigationPolicy decides.
 */
const ROUTE_ALL_URLS_THROUGH_POLICY = ['*'];

const IS_ANDROID = Platform.OS === 'android';
/** Where "open outside the app" goes: Safari on iPhone, the default browser on Android. */
const SYSTEM_BROWSER = IS_ANDROID ? 'your browser' : 'Safari';
const OPEN_IN_SYSTEM_BROWSER = IS_ANDROID ? 'Open in browser' : 'Open in Safari';

/** Tells the page's blocker (content.js) to turn the videos' sound on. */
const SOUND_ON_SCRIPT = "window.dispatchEvent(new Event('antireel:soundon')); true;";

type Session = { uri: string; key: number };
type HttpFailure = { status: number; url: string };

const renderNothing = () => <View />;

export function BrowserScreen() {
  const webViewRef = useRef<WebView<object>>(null);
  /** Last URL the main frame finished loading (including in-page navigations). */
  const committedUrlRef = useRef<string | null>(null);
  /** URL of the main-frame load in progress, for error messages and retry. */
  const pendingUrlRef = useRef<string | null>(null);
  const alertOpenRef = useRef(false);
  /** Latest canGoBack, for the Android back button handler. */
  const canGoBackRef = useRef(false);
  /**
   * Android: URL whose load just failed. The WebView then shows its own error page for that URL and
   * reports it as a new load start, which must not hide our error panel.
   */
  const failedUrlRef = useRef<string | null>(null);

  const [session, setSession] = useState<Session>({ uri: HOME_URL, key: 0 });
  const [history, setHistory] = useState({ canGoBack: false, canGoForward: false });
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [httpFailure, setHttpFailure] = useState<HttpFailure | null>(null);
  const [noticeVisible, setNoticeVisible] = useState(false);
  const [linkPromptVisible, setLinkPromptVisible] = useState(false);

  useEffect(() => {
    let active = true;
    hasSeenNotice().then((seen) => {
      if (active && !seen) setNoticeVisible(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const closeNotice = useCallback(() => {
    setNoticeVisible(false);
    void markNoticeSeen();
  }, []);

  const showBlockedLink = useCallback((url: string, reason: BlockReason, host: string | null) => {
    if (alertOpenRef.current) return; // one prompt at a time
    alertOpenRef.current = true;
    const done = () => {
      alertOpenRef.current = false;
    };
    if (reason === 'external-site' && host) {
      Alert.alert(
        'Link to another website',
        `This app only shows Instagram, so it did not open:\n\n${host}\n\nYou can open it in ${SYSTEM_BROWSER} instead.`,
        [
          { text: 'Stay here', style: 'cancel', onPress: done },
          {
            text: OPEN_IN_SYSTEM_BROWSER,
            onPress: () => {
              done();
              Linking.openURL(url).catch(() => undefined);
            },
          },
        ],
      );
    } else {
      Alert.alert(
        'Link not opened',
        'This link would leave the app (for example to open the Instagram app, where Reels are not blocked), so it was not opened.',
        [{ text: 'OK', onPress: done }],
      );
    }
  }, []);

  /** Loads a URL in the WebView, applying the same policy as in-page navigation. */
  const navigateTo = useCallback(
    (url: string) => {
      const decision = decideNavigation(url, true);
      if (decision.action === 'block') {
        if (decision.notify) showBlockedLink(decision.url, decision.reason, decision.host);
        return;
      }
      const target = decision.action === 'redirect' ? decision.target : url;
      failedUrlRef.current = null;
      setFailure(null);
      setHttpFailure(null);
      if (isInstagramUrl(committedUrlRef.current) && webViewRef.current) {
        // Navigate from inside the current Instagram page so back/forward history is kept.
        webViewRef.current.injectJavaScript(buildNavigationScript(target));
      } else {
        // No Instagram page to navigate from (the first load failed, or Android replaced the page with
        // its error page): load the target in a new WebView. A new key is needed every time, because
        // react-native-webview ignores a source whose URL equals the page the WebView shows, and after
        // a failed load that is the failed URL itself ("Try again" would load nothing).
        committedUrlRef.current = null;
        setSession((prev) => ({ uri: target, key: prev.key + 1 }));
      }
    },
    [showBlockedLink],
  );

  const onShouldStartLoadWithRequest = useCallback(
    (request: ShouldStartLoadRequest): boolean => {
      const decision = decideNavigation(request.url, request.isTopFrame);
      if (decision.action === 'allow') return true;
      if (decision.action === 'redirect') {
        // e.g. /<user>/reel/<id>/ -> /reels/<id>/ (the locked full-screen player), /reels/ -> /. Cancel
        // this load and start the replacement.
        setTimeout(() => navigateTo(decision.target), 0);
        return false;
      }
      if (decision.notify) {
        setTimeout(() => showBlockedLink(decision.url, decision.reason, decision.host), 0);
      }
      return false;
    },
    [navigateTo, showBlockedLink],
  );

  const onOpenWindow = useCallback(
    (event: WebViewOpenWindowEvent) => navigateTo(event.nativeEvent.targetUrl),
    [navigateTo],
  );

  const onLoadStart = useCallback(
    (event: WebViewNavigationEvent) => {
      const { url } = event.nativeEvent;
      if (IS_ANDROID) {
        // The WebView's own error page for a load that just failed: keep our error panel.
        if (url === failedUrlRef.current) return;
        // Safety net: on Android, react-native-webview lets a navigation through when the answer to
        // onShouldStartLoadWithRequest takes longer than 250 ms. Re-check every main-frame load and
        // leave a page the policy does not allow.
        const decision = decideNavigation(url, true);
        if (decision.action === 'block') {
          webViewRef.current?.stopLoading();
          if (canGoBackRef.current) {
            webViewRef.current?.goBack();
          } else {
            committedUrlRef.current = null;
            setSession((prev) => ({ uri: HOME_URL, key: prev.key + 1 }));
          }
          if (decision.notify) showBlockedLink(decision.url, decision.reason, decision.host);
          return;
        }
      }
      pendingUrlRef.current = url;
      setLoading(true);
      setProgress(0);
      setFailure(null);
      setHttpFailure(null);
    },
    [showBlockedLink],
  );

  const onLoadProgress = useCallback((event: WebViewProgressEvent) => {
    const value = event.nativeEvent.progress;
    setProgress(value);
    if (value >= 1) setLoading(false);
  }, []);

  const onLoad = useCallback((event: WebViewNavigationEvent) => {
    committedUrlRef.current = event.nativeEvent.url;
    setFailure(null);
  }, []);

  const onLoadEnd = useCallback(() => setLoading(false), []);

  const onError = useCallback((event: WebViewErrorEvent) => {
    event.preventDefault(); // render our own error panel instead of the library's default
    const { description, domain, code } = event.nativeEvent;
    if (IS_ANDROID) {
      // Android replaces the page with its own error page: there is no Instagram document left to
      // navigate from, so "Try again" must load the URL afresh (see navigateTo).
      failedUrlRef.current = event.nativeEvent.url;
      committedUrlRef.current = null;
    }
    setLoading(false);
    setFailure({
      kind: 'load',
      title: "This page couldn't be loaded",
      detail: `${description || 'Unknown error'} (${domain ?? 'error'} ${code})`,
      url: pendingUrlRef.current,
    });
  }, []);

  const onHttpError = useCallback((event: WebViewHttpErrorEvent) => {
    setHttpFailure({ status: event.nativeEvent.statusCode, url: event.nativeEvent.url });
  }, []);

  const onContentProcessDidTerminate = useCallback(() => {
    setLoading(false);
    setFailure({
      kind: 'terminated',
      title: 'The page stopped unexpectedly',
      detail: 'iOS ended the web page process (usually to free memory). Try again to reload it.',
      url: committedUrlRef.current,
    });
  }, []);

  /** Android: the WebView's renderer crashed or was killed. That WebView can't be reused; see retry(). */
  const onRenderProcessGone = useCallback((event: WebViewRenderProcessGoneEvent) => {
    setLoading(false);
    setFailure({
      kind: 'terminated',
      title: 'The page stopped unexpectedly',
      detail: event.nativeEvent.didCrash
        ? 'The web page process crashed. Try again to reload it.'
        : 'Android ended the web page process (usually to free memory). Try again to reload it.',
      url: committedUrlRef.current,
    });
  }, []);

  const onNavigationStateChange = useCallback((nav: WebViewNavigation) => {
    canGoBackRef.current = nav.canGoBack;
    setHistory((prev) =>
      prev.canGoBack === nav.canGoBack && prev.canGoForward === nav.canGoForward
        ? prev
        : { canGoBack: nav.canGoBack, canGoForward: nav.canGoForward },
    );
  }, []);

  const retry = useCallback(() => {
    if (!failure) return;
    if (failure.kind === 'terminated' && IS_ANDROID) {
      // A WebView whose renderer is gone must be replaced: remount it on the last page.
      const uri = failure.url ?? HOME_URL;
      setFailure(null);
      committedUrlRef.current = null;
      setSession((prev) => ({ uri, key: prev.key + 1 }));
    } else if (failure.kind === 'terminated') {
      setFailure(null);
      webViewRef.current?.reload();
    } else {
      navigateTo(failure.url ?? HOME_URL);
    }
  }, [failure, navigateTo]);

  const reload = useCallback(() => {
    if (failure) {
      retry();
      return;
    }
    setHttpFailure(null);
    webViewRef.current?.reload();
  }, [failure, retry]);

  const goHome = useCallback(() => navigateTo(HOME_URL), [navigateTo]);
  const goBack = useCallback(() => webViewRef.current?.goBack(), []);
  const goForward = useCallback(() => webViewRef.current?.goForward(), []);
  /**
   * The phone's volume buttons turn the videos' sound on, as in Instagram's own app: the video that
   * plays and every one after it, until you mute one (content.js). Builds without the native module
   * (iOS and Android 1.0.0) get this code over the air too, and simply skip it.
   */
  useEffect(() => {
    if (!AntiReelVolume) return undefined;
    const subscription = AntiReelVolume.addListener('onVolumeChange', ({ volume }) => {
      if (volume > 0) webViewRef.current?.injectJavaScript(SOUND_ON_SCRIPT);
    });
    return () => subscription.remove();
  }, []);

  /** Android hardware/gesture Back: go back in the page history first; at its start, leave the app. */
  useEffect(() => {
    if (!IS_ANDROID) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!canGoBackRef.current || !webViewRef.current) return false;
      webViewRef.current.goBack();
      return true;
    });
    return () => subscription.remove();
  }, []);

  const openTypedLink = useCallback(
    (value: string) => {
      setLinkPromptVisible(false);
      const url = normalizeUserUrl(value);
      if (url) navigateTo(url);
    },
    [navigateTo],
  );

  /** "Open Instagram link…": paste a link (e.g. a reel someone sent you); same policy as taps. */
  const promptForLink = useCallback(() => {
    if (IS_ANDROID) {
      setLinkPromptVisible(true); // Alert.prompt is iOS-only
      return;
    }
    Alert.prompt(
      'Open an Instagram link',
      'Paste an Instagram link. Reels links open as a single reel, never in the Reels feed.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Open',
          onPress: (value?: string) => {
            const url = normalizeUserUrl(value ?? '');
            if (url) navigateTo(url);
          },
        },
      ],
      'plain-text',
      '',
      'url',
    );
  }, [navigateTo]);

  const showMoreMenu = useCallback(() => {
    if (IS_ANDROID) {
      // ActionSheetIOS is iOS-only. Android alerts take up to three buttons: neutral, negative, positive.
      Alert.alert(
        'AntiReel',
        undefined,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'About', onPress: () => setNoticeVisible(true) },
          { text: 'Open Instagram link…', onPress: promptForLink },
        ],
        { cancelable: true },
      );
      return;
    }
    ActionSheetIOS.showActionSheetWithOptions(
      { options: ['Open Instagram link…', 'About Reels blocking', 'Cancel'], cancelButtonIndex: 2 },
      (index) => {
        if (index === 0) promptForLink();
        else if (index === 1) setNoticeVisible(true);
      },
    );
  }, [promptForLink]);

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top']} style={styles.top}>
        <View style={styles.progressTrack} accessibilityElementsHidden importantForAccessibility="no">
          {loading ? <View style={[styles.progressFill, { width: `${Math.max(progress, 0.08) * 100}%` }]} /> : null}
        </View>
      </SafeAreaView>

      <View style={styles.content}>
        {/* react-native-webview declares `WebView<P = undefined>` with props `WebViewProps & P`, which
            TypeScript 6 reduces to `never`; an explicit `object` keeps the real prop types. */}
        <WebView<object>
          key={session.key}
          ref={webViewRef}
          source={{ uri: session.uri }}
          style={styles.webView}
          originWhitelist={ROUTE_ALL_URLS_THROUGH_POLICY}
          onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
          onOpenWindow={onOpenWindow}
          // Reels blocker. Its first statement returns unless the page is instagram.com /
          // www.instagram.com / m.instagram.com. iOS: a WKUserScript at document start, main frame only.
          // Android: evaluated in the main frame when the page starts loading (onPageStarted).
          injectedJavaScriptBeforeContentLoaded={BLOCKER_SCRIPT}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly
          // Android only: run it again when the page has loaded, in case the early run missed the
          // new document. The script guards against running twice in one document.
          injectedJavaScript={IS_ANDROID ? BLOCKER_SCRIPT : undefined}
          injectedJavaScriptForMainFrameOnly
          // Instagram does not work without JavaScript.
          javaScriptEnabled
          allowsInlineMediaPlayback
          // No picture-in-picture: reels are short, and the feed should stay in the app.
          allowsPictureInPictureMediaPlayback={false}
          mediaPlaybackRequiresUserAction={false}
          allowsBackForwardNavigationGestures
          // Link previews would load pages outside the navigation policy.
          allowsLinkPreview={false}
          // No live camera or microphone for web pages (getUserMedia). Uploads go through the file
          // picker instead: on iPhone it offers Take Photo or Video, covered by the camera, microphone
          // and photo-library texts in app.json; on Android the app has no camera permission, so the
          // picker offers the gallery and files only.
          mediaCapturePermissionGrantType="deny"
          // Android: fullscreen video for pages that ask for it; never load HTTP content into HTTPS pages.
          allowsFullscreenVideo
          mixedContentMode="never"
          fraudulentWebsiteWarningEnabled
          webviewDebuggingEnabled={__DEV__}
          renderLoading={renderNothing}
          onLoadStart={onLoadStart}
          onLoadProgress={onLoadProgress}
          onLoad={onLoad}
          onLoadEnd={onLoadEnd}
          onError={onError}
          onHttpError={onHttpError}
          onContentProcessDidTerminate={onContentProcessDidTerminate}
          onRenderProcessGone={onRenderProcessGone}
          onNavigationStateChange={onNavigationStateChange}
        />
        {httpFailure && !failure ? (
          <HttpErrorBanner status={httpFailure.status} onReload={reload} onDismiss={() => setHttpFailure(null)} />
        ) : null}
        {failure ? <ErrorPanel failure={failure} onRetry={retry} onHome={goHome} /> : null}
      </View>

      <Toolbar
        canGoBack={history.canGoBack}
        canGoForward={history.canGoForward}
        loading={loading}
        onBack={goBack}
        onForward={goForward}
        onReload={reload}
        onHome={goHome}
        onMore={showMoreMenu}
      />

      <FirstRunNotice visible={noticeVisible} onClose={closeNotice} />
      {IS_ANDROID ? (
        <LinkPrompt
          visible={linkPromptVisible}
          onCancel={() => setLinkPromptVisible(false)}
          onOpen={openTypedLink}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.chrome,
  },
  top: {
    backgroundColor: colors.chrome,
  },
  progressTrack: {
    height: 3,
    backgroundColor: colors.chrome,
  },
  progressFill: {
    height: 3,
    backgroundColor: colors.accent,
  },
  content: {
    flex: 1,
  },
  webView: {
    flex: 1,
    backgroundColor: colors.chrome,
  },
});
