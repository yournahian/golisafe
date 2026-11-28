import React from 'react';
import {
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AppIcon from './AppIcon';

export type AppDialogTone = 'success' | 'info' | 'warning' | 'error' | 'photo';

export interface AppDialogAction {
  label: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'cancel';
  onPress?: () => void;
}

export interface AppDialogConfig {
  title: string;
  message?: string;
  tone?: AppDialogTone;
  actions?: AppDialogAction[];
}

export interface AppDialogProps {
  visible: boolean;
  config: AppDialogConfig | null;
  onDismiss: () => void;
  isDark?: boolean;
}

export const AppDialog: React.FC<AppDialogProps> = ({
  visible,
  config,
  onDismiss,
  isDark = true,
}) => {
  if (!visible || !config) return null;

  const tone = config.tone ?? 'info';
  const actions: AppDialogAction[] =
    config.actions && config.actions.length > 0
      ? config.actions
      : [{ label: 'OK', variant: 'primary' }];

  const toneVisual =
    tone === 'success'
      ? {
          icon: 'checkmark-circle' as const,
          color: '#34D399',
          bg: 'rgba(16, 185, 129, 0.16)',
          border: 'rgba(52, 211, 153, 0.4)',
        }
      : tone === 'photo'
        ? {
            icon: 'camera' as const,
            color: '#60A5FA',
            bg: 'rgba(59, 130, 246, 0.16)',
            border: 'rgba(96, 165, 250, 0.4)',
          }
        : tone === 'warning'
          ? {
              icon: 'alert-circle' as const,
              color: '#FBBF24',
              bg: 'rgba(245, 158, 11, 0.16)',
              border: 'rgba(251, 191, 36, 0.4)',
            }
          : tone === 'error'
            ? {
                icon: 'alert-circle' as const,
                color: '#F87171',
                bg: 'rgba(239, 68, 68, 0.16)',
                border: 'rgba(248, 113, 113, 0.4)',
              }
            : {
                icon: 'information-circle-outline' as const,
                color: '#60A5FA',
                bg: 'rgba(59, 130, 246, 0.16)',
                border: 'rgba(96, 165, 250, 0.4)',
              };

  const palette = isDark
    ? {
        cardBg: '#10182B',
        cardBorder: '#243556',
        title: '#F8FAFC',
        message: '#94A3B8',
        secBg: '#16223A',
        secBorder: '#2A3D63',
        secText: '#E2E8F0',
        cancelText: '#94A3B8',
      }
    : {
        cardBg: '#FFFFFF',
        cardBorder: '#CBD5E1',
        title: '#0F172A',
        message: '#475569',
        secBg: '#F1F5F9',
        secBorder: '#CBD5E1',
        secText: '#0F172A',
        cancelText: '#64748B',
      };

  const isStacked = actions.length >= 3;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onDismiss}
    >
      <TouchableOpacity
        style={styles.backdrop}
        activeOpacity={1}
        onPress={onDismiss}
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => {}}
          style={[
            styles.card,
            {
              backgroundColor: palette.cardBg,
              borderColor: palette.cardBorder,
            },
          ]}
        >
          <View
            style={[
              styles.iconBadge,
              {
                backgroundColor: toneVisual.bg,
                borderColor: toneVisual.border,
              },
            ]}
          >
            <AppIcon name={toneVisual.icon} size={26} color={toneVisual.color} />
          </View>

          <Text style={[styles.title, { color: palette.title }]}>
            {config.title}
          </Text>

          {config.message ? (
            <Text style={[styles.message, { color: palette.message }]}>
              {config.message}
            </Text>
          ) : null}

          <View
            style={[
              styles.actionsWrap,
              isStacked ? styles.actionsColumn : styles.actionsRow,
            ]}
          >
            {actions.map((action, idx) => {
              const variant = action.variant ?? 'secondary';
              const isPrimary = variant === 'primary';
              const isDanger = variant === 'danger';
              const isCancel = variant === 'cancel';

              return (
                <TouchableOpacity
                  key={`${action.label}-${idx}`}
                  style={[
                    styles.actionBtn,
                    !isStacked && { flex: 1 },
                    isPrimary && {
                      backgroundColor:
                        tone === 'success' ? '#10B981' : '#3B82F6',
                      borderColor: tone === 'success' ? '#34D399' : '#60A5FA',
                    },
                    isDanger && {
                      backgroundColor: 'rgba(239, 68, 68, 0.2)',
                      borderColor: '#EF4444',
                    },
                    !isPrimary &&
                      !isDanger &&
                      !isCancel && {
                        backgroundColor: palette.secBg,
                        borderColor: palette.secBorder,
                      },
                    isCancel && {
                      backgroundColor: 'transparent',
                      borderColor: 'transparent',
                      height: 38,
                    },
                  ]}
                  onPress={() => {
                    onDismiss();
                    action.onPress?.();
                  }}
                  activeOpacity={0.82}
                >
                  <Text
                    style={[
                      styles.actionText,
                      isPrimary && {
                        color: tone === 'success' ? '#06281E' : '#FFFFFF',
                        fontWeight: '800',
                      },
                      isDanger && { color: '#FCA5A5' },
                      !isPrimary &&
                        !isDanger &&
                        !isCancel && { color: palette.secText },
                      isCancel && {
                        color: palette.cancelText,
                        fontWeight: '600',
                      },
                    ]}
                  >
                    {action.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 11, 23, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 22,
    borderWidth: 1.2,
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 18,
    alignItems: 'center',
    gap: 10,
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 24,
  },
  iconBadge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 1.2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.2,
  },
  message: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  actionsWrap: {
    width: '100%',
    marginTop: 8,
    gap: 8,
  },
  actionsRow: {
    flexDirection: 'row',
  },
  actionsColumn: {
    flexDirection: 'column',
  },
  actionBtn: {
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  actionText: {
    fontSize: 13.5,
    fontWeight: '700',
  },
});

export default AppDialog;
