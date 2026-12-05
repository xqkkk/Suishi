// Chronicle's macOS usage sampler. Independently implemented with AppKit/AX.
// Emits JSON lines; it never captures screenshots, typed keys or document bodies.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <IOKit/IOKitLib.h>
#include <mach/mach_time.h>
#include <signal.h>
#include <unistd.h>

static double MonotonicMs() {
  static mach_timebase_info_data_t scale = [] { mach_timebase_info_data_t s; mach_timebase_info(&s); return s; }();
  return double(mach_continuous_time()) * scale.numer / scale.denom / 1e6;
}

// Prefer public per-display power queries, including clamshell/external screens.
// Registry fallback is best effort and may be absent on some hardware.
// Queried on every sample: in this background helper the NSWorkspace screen
// sleep/wake notifications never arrived (2.46.1), so a state read only at start
// stayed "off" all day when Chronicle was started while the screens were asleep.
static NSString *CurrentDisplayState() {
  CGDirectDisplayID displays[32];
  uint32_t count = 0;
  if (CGGetOnlineDisplayList(32, displays, &count) == kCGErrorSuccess && count) {
    BOOL allAsleep = YES;
    for (uint32_t i = 0; i < count; i++) {
      if (CGDisplayIsActive(displays[i])) return @"on";
      if (!CGDisplayIsAsleep(displays[i])) allAsleep = NO;
    }
    if (allAsleep) return @"off";
  }
  io_service_t service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IODisplayWrangler"));
  if (!service) return @"unknown";
  CFTypeRef property = IORegistryEntryCreateCFProperty(service, CFSTR("IOPowerManagement"), kCFAllocatorDefault, 0);
  IOObjectRelease(service);
  if (!property) return @"unknown";
  id data = CFBridgingRelease(property);
  NSNumber *value = [data isKindOfClass:[NSDictionary class]] ? data[@"CurrentPowerState"] : nil;
  if (![value isKindOfClass:[NSNumber class]]) return @"unknown";
  NSInteger power = value.integerValue;
  if (power >= 0 && power <= 2) return @"off";
  if (power == 3 || power == 4) return @"on";
  return @"unknown";
}

static void WriteJSON(NSDictionary *value) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  if (!data) return;
  @try {
    [[NSFileHandle fileHandleWithStandardOutput] writeData:data];
    [[NSFileHandle fileHandleWithStandardOutput] writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
  } @catch (NSException *error) { exit(0); }
}

// Separate, demand-only mode. It does not create a sampler, read the foreground
// application, request permissions, enumerate installed apps or accept paths.
static int ReadApplicationIcons() {
  char input[32768];
  if (!fgets(input, sizeof(input), stdin) || !strchr(input, '\n')) { WriteJSON(@{@"icons": @{}}); return 0; }
  NSData *json = [[NSString stringWithUTF8String:input] dataUsingEncoding:NSUTF8StringEncoding];
  id request = json ? [NSJSONSerialization JSONObjectWithData:json options:0 error:nil] : nil;
  NSMutableDictionary *icons = [NSMutableDictionary dictionary];
  if (![request isKindOfClass:NSDictionary.class] || ![request[@"platform"] isEqual:@"darwin"] || ![request[@"apps"] isKindOfClass:NSArray.class]) { WriteJSON(@{@"icons": icons}); return 0; }
  NSRegularExpression *identifier = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)+$" options:0 error:nil];
  NSArray *apps = request[@"apps"];
  for (NSUInteger index = 0; index < MIN((NSUInteger)64, apps.count); index++) {
    @autoreleasepool {
      @try {
        id app = apps[index];
        NSString *key = [app isKindOfClass:NSDictionary.class] ? app[@"key"] : nil;
        if (![key isKindOfClass:NSString.class] || key.length > 256 || ![identifier firstMatchInString:key options:0 range:NSMakeRange(0, key.length)] || icons[key]) continue;
        NSURL *url = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:key];
        if (!url.isFileURL || ![url.pathExtension.lowercaseString isEqual:@"app"] || ![[NSBundle bundleWithURL:url].bundleIdentifier isEqual:key]) continue;
        NSImage *source = [NSWorkspace.sharedWorkspace iconForFile:url.path];
        if (!source || source.size.width <= 0 || source.size.height <= 0) continue;
        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:64 pixelsHigh:64 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:256 bitsPerPixel:32];
        if (!bitmap) continue;
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
        NSGraphicsContext.currentContext.imageInterpolation = NSImageInterpolationHigh;
        [source drawInRect:NSMakeRect(0, 0, 64, 64) fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1.0 respectFlipped:NO hints:nil];
        [NSGraphicsContext restoreGraphicsState];
        NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (png.length && png.length <= 65536) icons[key] = [@"data:image/png;base64," stringByAppendingString:[png base64EncodedStringWithOptions:0]];
      } @catch (NSException *error) { /* Keep the UI's textual fallback. */ }
    }
  }
  WriteJSON(@{@"icons": icons}); return 0;
}

@interface UsageCapture : NSObject
@property BOOL captureTitles;
@property BOOL locked;
@property BOOL sleeping;
@property BOOL stopped;
@property double idleThreshold;
@property double lastTitleProbe;
@property pid_t titlePID;
@property(copy) NSString *cachedTitle;
@property(copy) NSString *displayState;
@property(strong) NSMutableArray *observers;
@property(strong) NSTimer *timer;
- (void)sample:(NSString *)reason;
- (void)command:(NSDictionary *)command;
- (void)stop;
@end

@implementation UsageCapture
- (instancetype)init {
  self = [super init];
  if (!self) return nil;
  _displayState = CurrentDisplayState();
  _idleThreshold = 180;
  _observers = [NSMutableArray array];
  NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
  __weak UsageCapture *weakSelf = self;
  NSDictionary *events = @{
    NSWorkspaceDidActivateApplicationNotification: @"application-change",
    NSWorkspaceScreensDidSleepNotification: @"display-sleep",
    NSWorkspaceScreensDidWakeNotification: @"display-wake",
    NSWorkspaceWillSleepNotification: @"system-sleep",
    NSWorkspaceDidWakeNotification: @"system-wake"
  };
  for (NSNotificationName name in events) {
    NSString *reason = events[name];
    id token = [center addObserverForName:name object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
      UsageCapture *strong = weakSelf;
      if (!strong) return;
      if ([reason isEqualToString:@"display-sleep"]) strong.displayState = @"off";
      if ([reason isEqualToString:@"display-wake"]) strong.displayState = @"on";
      if ([reason isEqualToString:@"system-sleep"]) strong.sleeping = YES;
      if ([reason isEqualToString:@"system-wake"]) {
        strong.sleeping = NO;
        strong.displayState = CurrentDisplayState();
      }
      [strong sample:reason];
    }];
    [_observers addObject:token];
  }
  _timer = [NSTimer scheduledTimerWithTimeInterval:2.0 repeats:YES block:^(NSTimer *timer) {
    [weakSelf sample:@"heartbeat"];
  }];
  _timer.tolerance = 0.15;
  return self;
}

- (void)sample:(NSString *)reason {
  if (self.stopped) return;
  @autoreleasepool {
    // Re-read the real display power state each time (cheap CoreGraphics calls);
    // keep the last known value only when the system cannot tell.
    NSString *display = CurrentDisplayState();
    if (![display isEqualToString:@"unknown"]) self.displayState = display;
    NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
    double idle = CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kCGAnyInputEventType);
    NSMutableDictionary *sample = [@{
      @"type": @"sample", @"timestamp": @((long long)(NSDate.date.timeIntervalSince1970 * 1000)),
      @"monotonicMs": @(MonotonicMs()), @"reason": reason,
      @"app": @{ @"name": front.localizedName ?: @"", @"bundleId": front.bundleIdentifier ?: @"", @"pid": @(front.processIdentifier) },
      @"idleSeconds": @(isfinite(idle) && idle >= 0 ? idle : 0),
      @"displayState": self.displayState ?: @"unknown", @"systemState": self.sleeping ? @"sleeping" : @"awake",
      @"titlePermission": !self.captureTitles ? @"not-requested" : (AXIsProcessTrusted() ? @"granted" : @"denied")
    } mutableCopy];
    // No prompt is made here. Opting in and granting AX access are separate.
    // Title polling is slower than the cheap idle heartbeat, except app switches.
    BOOL mayReadTitle = self.captureTitles && idle < self.idleThreshold && !self.locked && !self.sleeping && ![self.displayState isEqualToString:@"off"] && AXIsProcessTrusted() && front;
    if (!mayReadTitle || self.titlePID != front.processIdentifier) self.cachedTitle = nil;
    double monotonic = MonotonicMs();
    if (mayReadTitle && (self.titlePID != front.processIdentifier || !self.lastTitleProbe || monotonic - self.lastTitleProbe >= 5000)) {
      self.titlePID = front.processIdentifier;
      self.lastTitleProbe = monotonic;
      self.cachedTitle = nil;
      AXUIElementRef application = AXUIElementCreateApplication(front.processIdentifier);
      AXUIElementSetMessagingTimeout(application, 0.15);
      CFTypeRef window = NULL;
      if (AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute, &window) == kAXErrorSuccess && window) {
        if (CFGetTypeID(window) == AXUIElementGetTypeID()) {
          CFTypeRef title = NULL;
          if (AXUIElementCopyAttributeValue((AXUIElementRef)window, kAXTitleAttribute, &title) == kAXErrorSuccess && title) {
            if (CFGetTypeID(title) == CFStringGetTypeID()) {
              NSString *string = (__bridge NSString *)title;
              self.cachedTitle = [string substringToIndex:MIN((NSUInteger)1024, string.length)];
            }
            CFRelease(title);
          }
        }
        CFRelease(window);
      }
      CFRelease(application);
    }
    if (mayReadTitle && self.cachedTitle) sample[@"windowTitle"] = self.cachedTitle;
    WriteJSON(sample);
  }
}

- (void)command:(NSDictionary *)command {
  NSString *name = command[@"command"];
  if ([name isEqual:@"configure"]) {
    if ([command[@"captureTitles"] isKindOfClass:NSNumber.class]) self.captureTitles = [command[@"captureTitles"] boolValue];
    if ([command[@"locked"] isKindOfClass:NSNumber.class]) self.locked = [command[@"locked"] boolValue];
    if ([command[@"idleThreshold"] isKindOfClass:NSNumber.class]) self.idleThreshold = MAX(30.0, MIN(3600.0, [command[@"idleThreshold"] doubleValue]));
    [self sample:@"configuration"];
  } else if ([name isEqual:@"request-title-permission"]) {
    // This command is sent only from the user's explicit permission button.
    NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
    BOOL trusted = AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
    WriteJSON(@{@"type": @"permission", @"titlePermission": trusted ? @"granted" : @"denied"});
  } else if ([name isEqual:@"sample"]) {
    [self sample:@"requested"];
  } else if ([name isEqual:@"stop"]) [self stop];
}

- (void)stop {
  if (self.stopped) return;
  [self sample:@"stop"];
  self.stopped = YES;
  [self.timer invalidate];
  for (id token in self.observers) [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:token];
  WriteJSON(@{@"type": @"stopped"});
  CFRunLoopStop(CFRunLoopGetMain());
}
@end

int main(int argc, char **argv) {
  @autoreleasepool {
    signal(SIGPIPE, SIG_IGN);
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    for (int i = 1; i < argc; i++) if (strcmp(argv[i], "--icons-json") == 0) return ReadApplicationIcons();
    UsageCapture *capture = [UsageCapture new];
    for (int i = 1; i < argc; i++) {
      if (strcmp(argv[i], "--once") == 0) { [capture sample:@"startup"]; return 0; }
    }
    // Bounded JSONL input; EOF means parent exited, so don't leave an orphan.
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      char buffer[4096];
      while (fgets(buffer, sizeof(buffer), stdin)) {
        NSData *data = [[NSString stringWithUTF8String:buffer] dataUsingEncoding:NSUTF8StringEncoding];
        id command = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        if ([command isKindOfClass:NSDictionary.class]) dispatch_async(dispatch_get_main_queue(), ^{ [capture command:command]; });
      }
      dispatch_async(dispatch_get_main_queue(), ^{ [capture stop]; });
    });
    WriteJSON(@{@"type": @"ready", @"protocol": @1});
    [capture sample:@"startup"];
    CFRunLoopRun();
  }
  return 0;
}
