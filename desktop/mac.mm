// Small macOS operations missing from Electron. No renderer loads this module.
#import <Cocoa/Cocoa.h>
#import <AVFAudio/AVFAudio.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <node_api.h>
#include <sys/file.h>
#include <fcntl.h>
#include <unistd.h>

static napi_value argument(napi_env env, napi_callback_info info) {
  size_t n = 1;
  napi_value value;
  napi_get_cb_info(env, info, &n, &value, nullptr, nullptr);
  return value;
}

static NSString *text(napi_env env, napi_callback_info info) {
  napi_value value = argument(env, info);
  size_t n = 0;
  napi_get_value_string_utf8(env, value, nullptr, 0, &n);
  NSMutableData *data = [NSMutableData dataWithLength:n+1];
  napi_get_value_string_utf8(env, value, (char *)data.mutableBytes, n+1, &n);
  return [[NSString alloc] initWithBytes:data.bytes length:n encoding:NSUTF8StringEncoding];
}

static napi_value json(napi_env env, id value) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  napi_value result;
  napi_create_string_utf8(env, (const char *)data.bytes, data.length, &result);
  return result;
}

static NSWindow *window(napi_env env, napi_callback_info info) {
  void *ptr = nullptr;
  size_t n = 0;
  napi_get_buffer_info(env, argument(env, info), &ptr, &n);
  if (!ptr || n != sizeof(void *)) return nil;
  return [(__bridge NSView *)*(void **)ptr window];
}

// A non-key child does not reliably receive Chromium hover events on macOS.
// Observe its visible area without intercepting clicks or making it key.
@interface FlowxDecorationTracker : NSView {
  napi_threadsafe_function _change;
}
- (BOOL)observe:(napi_value)callback env:(napi_env)env;
@end

@implementation FlowxDecorationTracker
- (BOOL)observe:(napi_value)callback env:(napi_env)env {
  napi_value name;
  napi_create_string_utf8(env, "flowx:decoration-hover", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, callback, nullptr, name, 1, 1, nullptr, nullptr,
      nullptr, nullptr, &_change) != napi_ok) return NO;
  napi_unref_threadsafe_function(env, _change);
  self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
    options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
    owner:self userInfo:nil]];
  return YES;
}
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (void)mouseEntered:(NSEvent *)event { [self changed]; }
- (void)mouseExited:(NSEvent *)event { [self changed]; }
- (void)changed {
  // Coalesce boundaries. The plugin reads the current cursor position when
  // the callback runs, including when the pointer crossed the whole window.
  if (_change && napi_call_threadsafe_function(_change, nullptr, napi_tsfn_nonblocking) == napi_closing)
    _change = nullptr;
}
- (void)dealloc {
  if (_change) napi_release_threadsafe_function(_change, napi_tsfn_abort);
}
@end

static napi_value trackDecoration(napi_env env, napi_callback_info info) {
  NSView *content = window(env, info).contentView;
  napi_value args[2];
  size_t n = 2;
  napi_get_cb_info(env, info, &n, args, nullptr, nullptr);
  FlowxDecorationTracker *tracker = [[FlowxDecorationTracker alloc] initWithFrame:content.bounds];
  if (!content || n != 2 || ![tracker observe:args[1] env:env]) {
    napi_throw_error(env, nullptr, "Could not track decoration hover");
    return nullptr;
  }
  [content addSubview:tracker];
  return nullptr;
}

static napi_value lockDirectory(napi_env env, napi_callback_info info) {
  // CLOEXEC prevents the managed host and terminals keeping the lock alive.
  int fd = open(text(env, info).fileSystemRepresentation, O_RDWR|O_CREAT|O_CLOEXEC|O_NOFOLLOW, 0600);
  bool ok = fd >= 0 && flock(fd, LOCK_EX | LOCK_NB) == 0;
  if (!ok && fd >= 0) close(fd);
  napi_value result;
  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value drag(napi_env env, napi_callback_info info) {
  NSWindow *win = window(env, info);
  // Enter AppKit's native move loop after the asynchronous IPC handler returns.
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!win.visible || !(NSEvent.pressedMouseButtons & 1)) return;
    NSEvent *down = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown
      location:win.mouseLocationOutsideOfEventStream modifierFlags:0
      timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:win.windowNumber
      context:nil eventNumber:0 clickCount:1 pressure:1];
    [win performWindowDragWithEvent:down];
  });
  return nullptr;
}

static napi_value roundPanel(napi_env env, napi_callback_info info) {
  NSWindow *win = window(env, info);
  NSView *view = win.contentView;
  view.wantsLayer = YES;
  view.layer.cornerRadius = 18;
  view.layer.masksToBounds = YES;
  win.backgroundColor = NSColor.clearColor;
  win.opaque = NO;
  [win invalidateShadow];
  return nullptr;
}

static napi_value pasteFiles(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    NSMutableArray *items = [NSMutableArray array];
    for (NSURL *url in [board readObjectsForClasses:@[NSURL.class]
        options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}]) {
      NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:nil];
      if ([attrs.fileType isEqual:NSFileTypeRegular]) [items addObject:@[url.path, @(attrs.fileSize)]];
    }
    return json(env, items);
  }
}

// Electron's file-type icon is shared by all .app bundles. Request the
// bundle's own artwork above thumbnail size for the Retina menu.
static napi_value applicationIcon(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSString *path = text(env, info);
    NSWorkspace *ws = NSWorkspace.sharedWorkspace;
    NSImage *image = path.length ? [ws iconForFile:path] : [ws iconForContentType:UTTypeApplicationBundle];
    NSRect rect = NSMakeRect(0, 0, 64, 64);
    CGImageRef cg = [image CGImageForProposedRect:&rect context:nil hints:@{NSImageHintCTM:NSAffineTransform.transform}];
    if (!cg) return nullptr;
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithCGImage:cg];
    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (!png) return nullptr;
    napi_value result;
    napi_create_string_utf8(env, [png base64EncodedStringWithOptions:0].UTF8String, NAPI_AUTO_LENGTH, &result);
    return result;
  }
}

static napi_value applications(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSData *input = [text(env, info) dataUsingEncoding:NSUTF8StringEncoding];
    NSDictionary *args = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
    NSWorkspace *ws = NSWorkspace.sharedWorkspace;
    NSMutableArray *urls = [NSMutableArray array];
    if (args[@"file"]) {
      NSURL *file = [args[@"file"] isEqual:@"https"] ? [NSURL URLWithString:@"https://example.com/"]
        : [NSURL fileURLWithPath:args[@"file"]];
      NSURL *first = [ws URLForApplicationToOpenURL:file];
      if (first) [urls addObject:first];
      [urls addObjectsFromArray:[ws URLsForApplicationsToOpenURL:file]];
    } else {
      for (NSString *bundle in args[@"ids"]) {
        NSURL *url = [ws URLForApplicationWithBundleIdentifier:bundle];
        if (url) [urls addObject:url];
      }
    }
    NSMutableArray *result = [NSMutableArray array];
    for (NSURL *url in urls) {
      NSString *bundle = [NSBundle bundleWithURL:url].bundleIdentifier;
      if (!bundle || ![url.pathExtension isEqual:@"app"]) continue;
      NSString *name = [NSFileManager.defaultManager displayNameAtPath:url.path];
      [result addObject:@{@"id":bundle, @"app":url.path, @"label":name.stringByDeletingPathExtension}];
    }
    return json(env, result);
  }
}

// One cancellable utterance. AVFAudio can notify its delegate outside a JS
// call, so deliver events on Node's queue, just like decoration tracking.
@interface FlowxSpeech : NSObject <AVSpeechSynthesizerDelegate> {
  napi_threadsafe_function _change;
  AVSpeechSynthesizer *_synth;
}
- (BOOL)start:(NSDictionary *)input env:(napi_env)env callback:(napi_value)callback;
- (void)stop;
@end

static void speechEvent(napi_env env, napi_value callback, void *, void *event) {
  if (!env) return;
  napi_value receiver, value;
  napi_get_undefined(env, &receiver);
  napi_create_string_utf8(env, (const char *)event, NAPI_AUTO_LENGTH, &value);
  napi_call_function(env, receiver, callback, 1, &value, nullptr);
}

@implementation FlowxSpeech
- (BOOL)start:(NSDictionary *)input env:(napi_env)env callback:(napi_value)callback {
  napi_value name;
  napi_create_string_utf8(env, "flowx:speech", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, callback, nullptr, name, 0, 1, nullptr, nullptr,
      nullptr, speechEvent, &_change) != napi_ok) return NO;
  napi_unref_threadsafe_function(env, _change);
  AVSpeechUtterance *utterance = [AVSpeechUtterance speechUtteranceWithString:input[@"text"]];
  utterance.voice = [AVSpeechSynthesisVoice voiceWithLanguage:input[@"language"]];
  if ([input[@"muted"] boolValue]) utterance.volume = 0;
  _synth = [AVSpeechSynthesizer new];
  _synth.delegate = self;
  [_synth speakUtterance:utterance];
  return YES;
}
- (void)send:(const char *)event final:(BOOL)final {
  @synchronized (self) {
    if (!_change) return;
    if (event && napi_call_threadsafe_function(_change, (void *)event, napi_tsfn_nonblocking) == napi_closing)
      _change = nullptr;
    if (final && _change) {
      napi_release_threadsafe_function(_change, napi_tsfn_release);
      _change = nullptr;
    }
  }
}
- (void)speechSynthesizer:(AVSpeechSynthesizer *)s didStartSpeechUtterance:(AVSpeechUtterance *)u {
  [self send:"start" final:NO];
}
- (void)speechSynthesizer:(AVSpeechSynthesizer *)s didFinishSpeechUtterance:(AVSpeechUtterance *)u {
  [self send:"end" final:YES];
}
- (void)speechSynthesizer:(AVSpeechSynthesizer *)s didCancelSpeechUtterance:(AVSpeechUtterance *)u {
  [self send:"cancel" final:YES];
}
- (void)stop {
  [self send:nullptr final:YES];
  _synth.delegate = nil;
  [_synth stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
  _synth = nil;
}
@end

static napi_value speak(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value args[2], cancel;
    size_t n = 2;
    napi_get_cb_info(env, info, &n, args, nullptr, nullptr);
    NSData *data = [text(env, info) dataUsingEncoding:NSUTF8StringEncoding];
    NSDictionary *input = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    FlowxSpeech *speech = [FlowxSpeech new];
    if (n != 2 || ![speech start:input env:env callback:args[1]]) {
      napi_throw_error(env, nullptr, "Could not start speech");
      return nullptr;
    }
    void *handle = (__bridge_retained void *)speech;
    napi_create_function(env, "cancel", NAPI_AUTO_LENGTH, [](napi_env env, napi_callback_info info) -> napi_value {
      void *ptr;
      napi_get_cb_info(env, info, nullptr, nullptr, nullptr, &ptr);
      [(__bridge FlowxSpeech *)ptr stop];
      return nullptr;
    }, handle, &cancel);
    napi_add_finalizer(env, cancel, handle, [](napi_env, void *ptr, void *) {
      FlowxSpeech *speech = CFBridgingRelease(ptr);
      [speech stop];
    }, nullptr, nullptr);
    return cancel;
  }
}

// Preserve the platform cookie property list used by the TAPD host channel.
static napi_value readCookies(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSData *data = [[NSData alloc] initWithBase64EncodedString:text(env, info) options:0];
    id list = data ? [NSPropertyListSerialization propertyListWithData:data options:0 format:nil error:nil] : nil;
    NSMutableArray *out = [NSMutableArray array];
    if ([list isKindOfClass:NSArray.class]) for (id props in list) {
      if (![props isKindOfClass:NSDictionary.class]) continue;
      NSHTTPCookie *cookie = [NSHTTPCookie cookieWithProperties:props];
      if (!cookie) continue;
      NSMutableDictionary *obj = [@{@"name":cookie.name, @"value":cookie.value, @"path":cookie.path,
        @"secure":@(cookie.secure), @"httpOnly":@(cookie.HTTPOnly)} mutableCopy];
      obj[@"domain"] = cookie.domain;
      if (cookie.expiresDate) obj[@"expirationDate"] = @(cookie.expiresDate.timeIntervalSince1970);
      if (cookie.sameSitePolicy) obj[@"sameSite"] = [cookie.sameSitePolicy lowercaseString];
      [out addObject:obj];
    }
    return json(env, out);
  }
}

static napi_value writeCookies(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSData *input = [text(env, info) dataUsingEncoding:NSUTF8StringEncoding];
    NSArray *list = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
    NSMutableArray *out = [NSMutableArray array];
    for (NSDictionary *c in list) {
      NSMutableDictionary *item = [@{@"Name":c[@"name"], @"Value":c[@"value"], @"Domain":c[@"domain"], @"Path":c[@"path"]} mutableCopy];
      if ([c[@"secure"] boolValue]) item[@"Secure"] = @"TRUE";
      if ([c[@"httpOnly"] boolValue]) item[@"HttpOnly"] = @"TRUE";
      if (c[@"expirationDate"]) item[@"Expires"] = [NSDate dateWithTimeIntervalSince1970:[c[@"expirationDate"] doubleValue]];
      if ([@[@"lax", @"strict"] containsObject:c[@"sameSite"]]) item[@"SameSite"] = [c[@"sameSite"] capitalizedString];
      [out addObject:item];
    }
    NSData *data = [NSPropertyListSerialization dataWithPropertyList:out format:NSPropertyListBinaryFormat_v1_0 options:0 error:nil];
    napi_value result;
    napi_create_string_utf8(env, [data base64EncodedStringWithOptions:0].UTF8String, NAPI_AUTO_LENGTH, &result);
    return result;
  }
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
    {"trackDecoration", 0, trackDecoration},
    {"speak", 0, speak},
    {"lock", 0, lockDirectory}, {"drag", 0, drag}, {"roundPanel", 0, roundPanel},
    {"readCookies", 0, readCookies}, {"writeCookies", 0, writeCookies},
    {"pasteFiles", 0, pasteFiles}, {"applications", 0, applications}, {"applicationIcon", 0, applicationIcon}
  };
  napi_define_properties(env, exports, sizeof(methods)/sizeof(*methods), methods);
  return exports;
}
