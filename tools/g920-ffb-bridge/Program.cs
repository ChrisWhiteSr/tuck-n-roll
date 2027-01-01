using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;

record Frame([property: JsonRequired] double Torque, [property: JsonRequired] double Damper,
             [property: JsonRequired] double Spring, [property: JsonRequired] double Rumble)
{
    public readonly long Received = Stopwatch.GetTimestamp();
    public bool Expired => Stopwatch.GetElapsedTime(Received).TotalMilliseconds >= 250;
    public bool Silent => Torque == 0 && Damper == 0 && Spring == 0 && Rumble == 0;
    public bool Valid => Torque is >= -1 and <= 1 && Damper is >= 0 and <= 1
        && Spring is >= 0 and <= 1 && Rumble is >= 0 and <= 1;
}

static class Program
{
    const string Address = "http://127.0.0.1:5174/";
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { NumberHandling = JsonNumberHandling.Strict };
    static readonly AutoResetEvent Wake = new(false);
    static readonly ManualResetEventSlim Finished = new(false);
    static volatile bool exiting, acquired;
    static volatile string name = "", error = "";
    static volatile Frame? latest;
    static volatile WebSocket? socket;
    static int busy, releaseRequested;

    static void Shutdown()
    {
        exiting = true;
        Wake.Set();
    }

    static void Main()
    {
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; Shutdown(); };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => { Shutdown(); Finished.Wait(1000); };
        using var http = new HttpListener();
        http.Prefixes.Add(Address);
        try
        {
            http.Start();
            using var wheel = new Wheel();
            Console.WriteLine($"MOTOFIT G920 force feedback listening at {Address}");
            _ = Listen(http);
            Run(wheel);
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); Environment.ExitCode = 1; }
        finally { Shutdown(); Finished.Set(); }
    }

    // Keep the HWND and all DirectInput calls on this thread. The network thread
    // replaces a single snapshot, so rendering stalls never queue a series of pulls.
    static void Run(Wheel wheel)
    {
        Frame? applied = null;
        long probeAt = 0;
        while (!exiting)
        {
            wheel.Pump();
            try
            {
                // A new connection or rapid refocus must not overwrite a pending stop.
                if (Interlocked.Exchange(ref releaseRequested, 0) != 0 && acquired)
                {
                    wheel.ReleaseWheel();
                    acquired = false;
                    applied = null;
                }
                var frame = latest;
                if (frame == null || frame.Silent || frame.Expired)
                {
                    if (acquired) wheel.ReleaseWheel();
                    acquired = false;
                    applied = null;
                    if (Environment.TickCount64 >= probeAt)
                    {
                        probeAt = Environment.TickCount64 + 3000;
                        name = wheel.Find();
                    }
                }
                else if (!ReferenceEquals(frame, applied))
                {
                    if (!acquired)
                    {
                        wheel.Acquire();
                        acquired = true;
                        error = "";
                    }
                    // Acquisition can take time. Recheck the latest input before starting effects.
                    frame = latest;
                    if (exiting || frame == null || frame.Expired || frame.Silent ||
                        Volatile.Read(ref releaseRequested) != 0) continue;
                    wheel.Apply(frame);
                    applied = frame;
                }
            }
            catch (Exception e)
            {
                wheel.ReleaseWheel();
                acquired = false;
                latest = applied = null;
                error = e.Message;
                name = "";
                socket?.Abort();
                Console.Error.WriteLine(error);
            }
            Wake.WaitOne(acquired ? 4 : 100);
        }
    }

    static async Task Listen(HttpListener http)
    {
        try
        {
            while (!exiting) _ = Serve(await http.GetContextAsync());
        }
        catch (Exception e) when (e is HttpListenerException or ObjectDisposedException) { Shutdown(); }
    }

    static bool Local(string? origin) => origin == null ||
        (Uri.TryCreate(origin, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https" &&
         uri.Host is "localhost" or "127.0.0.1" or "[::1]");

    static async Task Serve(HttpListenerContext context)
    {
        var request = context.Request;
        var response = context.Response;
        bool owner = false;
        try
        {
            if (request.HttpMethod == "GET" && request.Url?.AbsolutePath == "/status")
            {
                response.Headers["Access-Control-Allow-Origin"] = "*";
                response.Headers["Cache-Control"] = "no-store";
                response.ContentType = "application/json";
                var deviceName = name;
                var bytes = JsonSerializer.SerializeToUtf8Bytes(new {
                    connected = deviceName.Length != 0, deviceName, acquired, lastError = error,
                    inUse = Volatile.Read(ref busy) != 0
                });
                response.ContentLength64 = bytes.Length;
                await response.OutputStream.WriteAsync(bytes);
                return;
            }
            if (!request.IsWebSocketRequest || request.Url?.AbsolutePath != "/ffb") { response.StatusCode = 404; return; }
            if (!Local(request.Headers["Origin"])) { response.StatusCode = 403; return; }
            if (name.Length == 0) { response.StatusCode = 503; return; }
            owner = Interlocked.CompareExchange(ref busy, 1, 0) == 0;
            if (!owner) { response.StatusCode = 409; return; }

            socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
            var buffer = new byte[512];
            while (!exiting && socket.State == WebSocketState.Open)
            {
                int size = 0;
                ValueWebSocketReceiveResult part;
                do
                {
                    if (size == buffer.Length) return;
                    part = await socket.ReceiveAsync(buffer.AsMemory(size), CancellationToken.None);
                    if (part.MessageType == WebSocketMessageType.Close)
                    {
                        StopInput();
                        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None);
                        return;
                    }
                    if (part.MessageType != WebSocketMessageType.Text) return;
                    size += part.Count;
                } while (!part.EndOfMessage);
                var frame = JsonSerializer.Deserialize<Frame>(buffer.AsSpan(0, size), Json);
                if (frame is not { Valid: true }) return;
                latest = frame;
                if (frame.Silent) Interlocked.Exchange(ref releaseRequested, 1);
                Wake.Set();
            }
        }
        catch (Exception e) when (e is WebSocketException or JsonException or IOException or HttpListenerException
                                   or OperationCanceledException or ObjectDisposedException) { }
        finally
        {
            if (owner)
            {
                StopInput();
                socket?.Dispose();
                socket = null;
                Volatile.Write(ref busy, 0);
            }
            response.Close();
        }
    }

    static void StopInput()
    {
        latest = null;
        Interlocked.Exchange(ref releaseRequested, 1);
        Wake.Set();
    }
}

sealed unsafe class Wheel : IDisposable
{
    [DllImport("kernel32.dll")] static extern nint GetModuleHandleW(nint name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern nint CreateWindowExW(uint exStyle, string cls, string title, uint style,
        int x, int y, int width, int height, nint parent, nint menu, nint instance, nint param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(nint hwnd);
    [DllImport("user32.dll")] static extern bool PeekMessageW(void* msg, nint hwnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")] static extern nint DispatchMessageW(void* msg);
    [DllImport("dinput8.dll")] static extern int DirectInput8Create(nint instance, uint version, Guid* iid, out nint di, nint outer);

    [StructLayout(LayoutKind.Sequential)]
    struct Instance
    {
        public uint Size;
        public Guid Id, Product;
        public uint Type;
        public fixed char Name[260], ProductName[260];
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ObjectFormat { public Guid* Id; public uint Offset, Type, Flags; }
    [StructLayout(LayoutKind.Sequential)]
    struct DataFormat { public uint Size, ObjectSize, Flags, DataSize, Count; public ObjectFormat* Objects; }
    [StructLayout(LayoutKind.Sequential)]
    struct Property { public uint Size, HeaderSize, Object, How, Value; }
    [StructLayout(LayoutKind.Sequential)]
    struct Condition { public int Offset, Positive, Negative, MaxPositive, MaxNegative, DeadBand; }
    [StructLayout(LayoutKind.Sequential)]
    struct Effect
    {
        public uint Size, Flags, Duration, Period, Gain, Trigger, Repeat, Count;
        public int* Axes;
        public int* Direction;
        public void* Envelope;
        public uint Bytes;
        public void* Data;
        public uint Delay;
    }

    readonly nint hwnd, di;
    Guid instance;
    nint device, constant, damper, spring;
    static nint Slot(nint obj, int index) => (*(nint**)obj)[index];
    static void Check(int hr, string operation)
    {
        if (hr < 0) throw new COMException($"{operation} failed (0x{hr:X8})", hr);
    }

    public Wheel()
    {
        var module = GetModuleHandleW(0);
        // The system STATIC class supplies a window procedure. No WS_VISIBLE or WS_CHILD.
        hwnd = CreateWindowExW(0, "STATIC", "MOTOFIT G920", 0, 0, 0, 1, 1, 0, 0, module, 0);
        if (hwnd == 0) throw new System.ComponentModel.Win32Exception();
        Guid iid = new("bf798031-483a-4da2-aa99-5d64ed369700");
        Check(DirectInput8Create(module, 0x0800, &iid, out di, 0), "DirectInput8Create");
    }

    public void Pump()
    {
        byte* msg = stackalloc byte[64]; // MSG on both x86 and x64
        while (PeekMessageW(msg, 0, 0, 0, 1)) DispatchMessageW(msg);
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvStdcall)])]
    static int Match(Instance* entry, Instance* found)
    {
        // Only address the G920. Never send wheel forces to an arbitrary game controller.
        if (*(uint*)&entry->Product != 0xc262046d) return 1;
        *found = *entry;
        return 0;
    }

    public string Find()
    {
        Instance found = default;
        var enumerate = (delegate* unmanaged[Stdcall]<nint, uint, delegate* unmanaged[Stdcall]<Instance*, Instance*, int>, Instance*, uint, int>)Slot(di, 4);
        Check(enumerate(di, 4, &Match, &found, 0x101), "EnumDevices"); // GAMECTRL, ATTACHEDONLY | FORCEFEEDBACK
        instance = found.Id;
        return instance == Guid.Empty ? "" : new string(found.ProductName);
    }

    public void Acquire()
    {
        Guid id = instance;
        nint ptr = 0;
        var create = (delegate* unmanaged[Stdcall]<nint, Guid*, nint*, nint, int>)Slot(di, 3);
        Check(create(di, &id, &ptr, 0), "CreateDevice");
        device = ptr;
        Guid x = new("a36d02e0-c9f3-11cf-bfc7-444553540000");
        ObjectFormat axis = new() { Id = &x, Type = 0xffff03 }; // DIDFT_AXIS | DIDFT_ANYINSTANCE
        DataFormat format = new() { Size = (uint)sizeof(DataFormat), ObjectSize = (uint)sizeof(ObjectFormat),
            Flags = 1, DataSize = 4, Count = 1, Objects = &axis };
        Check(((delegate* unmanaged[Stdcall]<nint, DataFormat*, int>)Slot(device, 11))(device, &format), "SetDataFormat");
        Check(((delegate* unmanaged[Stdcall]<nint, nint, uint, int>)Slot(device, 13))(device, hwnd, 1 | 8),
            "SetCooperativeLevel (EXCLUSIVE | BACKGROUND)");
        Property off = new() { Size = (uint)sizeof(Property), HeaderSize = 16, Value = 0 };
        Check(((delegate* unmanaged[Stdcall]<nint, nint, Property*, int>)Slot(device, 6))(device, 9, &off), "DIPROP_AUTOCENTER");
        Check(((delegate* unmanaged[Stdcall]<nint, int>)Slot(device, 7))(device), "Acquire");
        constant = CreateEffect(new("13541c20-8e33-11d0-9ad0-00a0c9a06e35"), false);
        damper = CreateEffect(new("13541c28-8e33-11d0-9ad0-00a0c9a06e35"), true);
        spring = CreateEffect(new("13541c27-8e33-11d0-9ad0-00a0c9a06e35"), true);
    }

    nint CreateEffect(Guid guid, bool condition)
    {
        int axis = 0, direction = condition ? 0 : 10000;
        Condition zero = default;
        // Short hardware lifetime backs up the independent 250 ms software watchdog.
        Effect effect = new() { Size = (uint)sizeof(Effect), Flags = 0x12, Duration = 200_000, Gain = 10000,
            Trigger = uint.MaxValue, Count = 1, Axes = &axis, Direction = &direction,
            Bytes = condition ? (uint)sizeof(Condition) : 4, Data = &zero };
        nint handle = 0;
        var create = (delegate* unmanaged[Stdcall]<nint, Guid*, Effect*, nint*, nint, int>)Slot(device, 18);
        Check(create(device, &guid, &effect, &handle, 0), $"CreateEffect {guid}");
        return handle;
    }

    static void Set(nint handle, void* data, uint bytes)
    {
        Effect effect = new() { Size = (uint)sizeof(Effect), Flags = 0x12, Data = data, Bytes = bytes };
        const uint DIEP_TYPESPECIFICPARAMS = 0x100, DIEP_START = 0x20000000;
        var update = (delegate* unmanaged[Stdcall]<nint, Effect*, uint, int>)Slot(handle, 6);
        Check(update(handle, &effect, DIEP_TYPESPECIFICPARAMS | DIEP_START), "SetParameters");
    }

    static void Resistance(nint handle, double amount)
    {
        int value = (int)Math.Round(amount * 10000);
        Condition c = new() { Positive = value, Negative = value, MaxPositive = value, MaxNegative = value };
        Set(handle, &c, (uint)sizeof(Condition));
    }

    public void Apply(Frame frame)
    {
        double phase = Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency * Math.Tau * 32;
        double torque = frame.Torque + .12 * frame.Rumble * Math.Sin(phase);
        int magnitude = (int)Math.Round(Math.Clamp(torque, -1, 1) * 10000);
        Set(constant, &magnitude, 4);
        Resistance(damper, frame.Damper);
        Resistance(spring, frame.Spring);
    }

    static void Stop(ref nint effect)
    {
        if (effect == 0) return;
        ((delegate* unmanaged[Stdcall]<nint, int>)Slot(effect, 8))(effect);
        Marshal.Release(effect);
        effect = 0;
    }

    public void ReleaseWheel()
    {
        if (device == 0) return;
        Stop(ref constant);
        Stop(ref damper);
        Stop(ref spring);
        ((delegate* unmanaged[Stdcall]<nint, uint, int>)Slot(device, 22))(device, 2); // DISFFC_STOPALL
        ((delegate* unmanaged[Stdcall]<nint, int>)Slot(device, 8))(device); // Unacquire
        Marshal.Release(device);
        device = 0;
    }

    public void Dispose()
    {
        ReleaseWheel();
        Marshal.Release(di);
        DestroyWindow(hwnd);
    }
}
