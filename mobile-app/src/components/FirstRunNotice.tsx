import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '../theme';

/** The phone's own browser, which AntiReel cannot change. */
const SYSTEM_BROWSER = Platform.OS === 'android' ? 'your web browser' : 'Safari';

type Props = {
  visible: boolean;
  onClose: () => void;
};

/** Shown on first launch (and from the About button): what this app can and cannot filter. */
export function FirstRunNotice({ visible, onClose }: Props) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={styles.title} accessibilityRole="header">
            Reels are blocked in this app only
          </Text>
          <Text style={styles.body}>
            AntiReel shows Instagram's mobile website without the Reels feed. Stories and the reels in your home feed
            work as usual; opening a reel shows just that one reel, never the endless Reels feed.
          </Text>
          <Text style={styles.body}>
            It cannot change the official Instagram app, {SYSTEM_BROWSER}, or Instagram links opened from other apps.
            Reels still appear there, so delete or avoid the Instagram app.
          </Text>
          <Text style={styles.body}>
            Links to other websites are never opened automatically; you are asked first. Sign in with your Instagram
            username and password: "Continue with Facebook" would need facebook.com, which this app does not open.
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            style={({ pressed }) => [styles.button, pressed ? styles.buttonPressed : null]}
          >
            <Text style={styles.buttonText}>Got it</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: 16,
    padding: 22,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.chromeBorder,
  },
  title: {
    color: colors.text,
    fontSize: 19,
    fontWeight: '700',
    marginBottom: 12,
  },
  body: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
    marginBottom: 10,
  },
  button: {
    marginTop: 8,
    backgroundColor: colors.accent,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  buttonPressed: {
    opacity: 0.8,
  },
  buttonText: {
    color: colors.buttonText,
    fontSize: 16,
    fontWeight: '600',
  },
});
