import ctypes, time
x=ctypes.CDLL('libX11.so.6'); t=ctypes.CDLL('libXtst.so.6')
P=ctypes.c_void_p; U=ctypes.c_ulong; I=ctypes.c_int
x.XOpenDisplay.argtypes=[ctypes.c_char_p]; x.XOpenDisplay.restype=P
d=x.XOpenDisplay(None)
if not d: raise RuntimeError('X display unavailable')
x.XDefaultRootWindow.argtypes=[P]; x.XDefaultRootWindow.restype=U
x.XQueryTree.argtypes=[P,U,ctypes.POINTER(U),ctypes.POINTER(U),ctypes.POINTER(ctypes.POINTER(U)),ctypes.POINTER(ctypes.c_uint)]
x.XFetchName.argtypes=[P,U,ctypes.POINTER(ctypes.c_char_p)];x.XFree.argtypes=[P]
x.XSetInputFocus.argtypes=[P,U,I,U];x.XKeysymToKeycode.argtypes=[P,U];x.XKeysymToKeycode.restype=ctypes.c_ubyte
x.XStringToKeysym.argtypes=[ctypes.c_char_p];x.XStringToKeysym.restype=U
x.XFlush.argtypes=[P];t.XTestFakeKeyEvent.argtypes=[P,ctypes.c_uint,I,U]
root=U();parent=U();children=ctypes.POINTER(U)();n=ctypes.c_uint()
if not x.XQueryTree(d,x.XDefaultRootWindow(d),ctypes.byref(root),ctypes.byref(parent),ctypes.byref(children),ctypes.byref(n)):raise RuntimeError('X query failed')
wins=[]
for i in range(n.value):
 w=children[i]; name=ctypes.c_char_p()
 if x.XFetchName(d,w,ctypes.byref(name)) and name.value:
  s=name.value.decode('utf-8','replace');x.XFree(name)
 else: s=''
 wins.append((w,s))
x.XFree(children)
x.XGetGeometry.argtypes=[P,U,ctypes.POINTER(U),ctypes.POINTER(I),ctypes.POINTER(I),ctypes.POINTER(ctypes.c_uint),ctypes.POINTER(ctypes.c_uint),ctypes.POINTER(ctypes.c_uint),ctypes.POINTER(ctypes.c_uint)]
choices=[]
for w,s in wins:
 r=U(); px=I();py=I();wid=ctypes.c_uint();hei=ctypes.c_uint();border=ctypes.c_uint();depth=ctypes.c_uint()
 if x.XGetGeometry(d,w,ctypes.byref(r),ctypes.byref(px),ctypes.byref(py),ctypes.byref(wid),ctypes.byref(hei),ctypes.byref(border),ctypes.byref(depth)) and wid.value>=800 and hei.value>=600: choices.append((w,s))
if len(choices)!=1:raise RuntimeError('Cannot uniquely identify browser window: '+repr([s for _,s in wins]))
x.XMapRaised.argtypes=[P,U];x.XMapRaised(d,choices[0][0]);x.XFlush(d);time.sleep(.3)
x.XSetInputFocus(d,choices[0][0],1,0);x.XFlush(d);time.sleep(.2)
ctrl=x.XKeysymToKeycode(d,x.XStringToKeysym(b'Control_L'));key=x.XKeysymToKeycode(d,x.XStringToKeysym(b'equal'))
if not ctrl or not key:raise RuntimeError('key mapping unavailable')
for _ in range(5):
 t.XTestFakeKeyEvent(d,ctrl,1,0);t.XTestFakeKeyEvent(d,key,1,0);t.XTestFakeKeyEvent(d,key,0,0);t.XTestFakeKeyEvent(d,ctrl,0,0);x.XFlush(d);time.sleep(.15)
print('X11_KEYS_SENT',choices[0][1])
