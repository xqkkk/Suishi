// Native desktop placement for the local macOS calendar (Node-API ABI).
// Electron's setAlwaysOnTop also asks Chromium to change its z-order; Chromium
// adds NSWindowCollectionBehaviorManaged, which is incompatible with Stationary.
// Keep these two native properties together and bypass that Chromium path.

#define NAPI_VERSION 8
#include <node_api.h>

#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>

#include <cstring>

namespace {

bool Check(napi_env env, napi_status status) {
  if (status == napi_ok) return true;
  bool pending = false;
  napi_is_exception_pending(env, &pending);
  if (!pending) napi_throw_error(env, nullptr, "Node-API operation failed");
  return false;
}

NSWindow* WindowFromHandle(napi_env env, napi_callback_info info) {
  if (![NSThread isMainThread]) {
    napi_throw_error(env, nullptr, "Native window access requires the main thread");
    return nil;
  }
  size_t count = 1;
  napi_value argument;
  if (!Check(env, napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr)))
    return nil;
  if (count != 1) {
    napi_throw_type_error(env, nullptr, "Expected getNativeWindowHandle() Buffer");
    return nil;
  }
  bool is_buffer = false;
  if (!Check(env, napi_is_buffer(env, argument, &is_buffer))) return nil;
  if (!is_buffer) {
    napi_throw_type_error(env, nullptr, "Expected getNativeWindowHandle() Buffer");
    return nil;
  }
  void* bytes = nullptr;
  size_t length = 0;
  if (!Check(env, napi_get_buffer_info(env, argument, &bytes, &length))) return nil;
  if (length != sizeof(void*)) {
    napi_throw_range_error(env, nullptr, "Native window handle has an invalid size");
    return nil;
  }
  void* pointer = nullptr;
  std::memcpy(&pointer, bytes, sizeof(pointer));
  if (pointer == nullptr) {
    napi_throw_error(env, nullptr, "Native window handle is null");
    return nil;
  }
  // Electron returns the NSView* address, not the NSWindow* address. Callers must
  // use a live BrowserWindow and never retain its handle after it is destroyed.
  NSView* view = (__bridge NSView*)pointer;
  NSWindow* window = [view window];
  if (window == nil) {
    napi_throw_error(env, nullptr, "Native view is not attached to a window");
    return nil;
  }
  return window;
}

bool Number(napi_env env, napi_value object, const char* name, double number) {
  napi_value value;
  return Check(env, napi_create_double(env, number, &value)) &&
         Check(env, napi_set_named_property(env, object, name, value));
}

bool Boolean(napi_env env, napi_value object, const char* name, bool boolean) {
  napi_value value;
  return Check(env, napi_get_boolean(env, boolean, &value)) &&
         Check(env, napi_set_named_property(env, object, name, value));
}

napi_value Snapshot(napi_env env, NSWindow* window) {
  napi_value result;
  if (!Check(env, napi_create_object(env, &result))) return nullptr;
  const NSUInteger behavior = window.collectionBehavior;
  const NSRect frame = window.frame;
  if (!Number(env, result, "level", window.level) ||
      !Number(env, result, "desktopLevel", CGWindowLevelForKey(kCGDesktopWindowLevelKey)) ||
      !Number(env, result, "desktopIconLevel", CGWindowLevelForKey(kCGDesktopIconWindowLevelKey)) ||
      !Number(env, result, "normalLevel", CGWindowLevelForKey(kCGNormalWindowLevelKey)) ||
      !Number(env, result, "collectionBehavior", behavior) ||
      !Number(env, result, "occlusionState", window.occlusionState) ||
      !Number(env, result, "windowId", window.windowNumber) ||
      !Number(env, result, "alphaValue", window.alphaValue) ||
      !Number(env, result, "pressedMouseButtons", [NSEvent pressedMouseButtons]) ||
      !Boolean(env, result, "managed", (behavior & NSWindowCollectionBehaviorManaged) != 0) ||
      !Boolean(env, result, "transient", (behavior & NSWindowCollectionBehaviorTransient) != 0) ||
      !Boolean(env, result, "stationary", (behavior & NSWindowCollectionBehaviorStationary) != 0) ||
      !Boolean(env, result, "canJoinAllSpaces", (behavior & NSWindowCollectionBehaviorCanJoinAllSpaces) != 0) ||
      !Boolean(env, result, "ignoresCycle", (behavior & NSWindowCollectionBehaviorIgnoresCycle) != 0) ||
      !Boolean(env, result, "isVisible", window.visible) ||
      !Boolean(env, result, "onActiveSpace", window.onActiveSpace) ||
      !Boolean(env, result, "occlusionVisible", (window.occlusionState & NSWindowOcclusionStateVisible) != 0) ||
      !Boolean(env, result, "isKeyWindow", window.keyWindow) ||
      !Boolean(env, result, "isMiniaturized", window.miniaturized) ||
      !Boolean(env, result, "ignoresMouseEvents", window.ignoresMouseEvents) ||
      !Boolean(env, result, "hidesOnDeactivate", window.hidesOnDeactivate) ||
      !Number(env, result, "frameX", frame.origin.x) ||
      !Number(env, result, "frameY", frame.origin.y) ||
      !Number(env, result, "frameWidth", frame.size.width) ||
      !Number(env, result, "frameHeight", frame.size.height))
    return nullptr;
  return result;
}

napi_value ConfigureDesktop(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSWindow* window = WindowFromHandle(env, info);
    if (window == nil) return nullptr;
    @try {
      window.level = CGWindowLevelForKey(kCGDesktopIconWindowLevelKey) + 1;
      window.ignoresMouseEvents = NO;
      window.hidesOnDeactivate = NO;
      // Exact assignment removes Managed/Transient and every conflicting flag.
      // Apply this last, after any Electron show/level/style calls.
      window.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
                                  NSWindowCollectionBehaviorStationary |
                                  NSWindowCollectionBehaviorIgnoresCycle;
      return Snapshot(env, window);
    } @catch (NSException* exception) {
      napi_throw_error(env, nullptr, exception.reason.UTF8String ?: "NSWindow configuration failed");
      return nullptr;
    }
  }
}

// 普通窗口模式：回到一般窗口的层级，只在当前桌面空间里，跟着“调度中心”和“显示桌面”走。
// 和上面一样整项赋值，把桌面层留下的 Stationary / CanJoinAllSpaces / IgnoresCycle 一并去掉。
napi_value ConfigureNormal(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSWindow* window = WindowFromHandle(env, info);
    if (window == nil) return nullptr;
    @try {
      window.level = CGWindowLevelForKey(kCGNormalWindowLevelKey);
      window.ignoresMouseEvents = NO;
      window.hidesOnDeactivate = NO;
      // 窗口不支持全屏（fullscreenable: false），和 Electron 给这类窗口的默认值一致。
      window.collectionBehavior = NSWindowCollectionBehaviorManaged |
                                  NSWindowCollectionBehaviorParticipatesInCycle |
                                  NSWindowCollectionBehaviorFullScreenAuxiliary;
      return Snapshot(env, window);
    } @catch (NSException* exception) {
      napi_throw_error(env, nullptr, exception.reason.UTF8String ?: "NSWindow configuration failed");
      return nullptr;
    }
  }
}

napi_value InspectWindow(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSWindow* window = WindowFromHandle(env, info);
    if (window == nil) return nullptr;
    return Snapshot(env, window);
  }
}

napi_value Initialize(napi_env env, napi_value exports) {
  const napi_property_descriptor methods[] = {
      {"configureDesktop", nullptr, ConfigureDesktop, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"configureNormal", nullptr, ConfigureNormal, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"inspectWindow", nullptr, InspectWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (!Check(env, napi_define_properties(env, exports, 3, methods))) return nullptr;
  return exports;
}

}  // namespace

NAPI_MODULE(mac_desktop, Initialize)
