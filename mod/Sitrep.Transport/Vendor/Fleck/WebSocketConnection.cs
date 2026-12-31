#nullable disable
using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Threading.Tasks;

namespace Sitrep.Vendor.Fleck
{
  public class WebSocketConnection : IWebSocketConnection
  {
    public WebSocketConnection(ISocket socket, Action<IWebSocketConnection> initialize, Func<byte[], WebSocketHttpRequest> parseRequest, Func<WebSocketHttpRequest, IHandler> handlerFactory, Func<IEnumerable<string>, string> negotiateSubProtocol)
    {
      Socket = socket;
      OnOpen = () => { };
      OnClose = () => { };
      OnMessage = x => { };
      OnBinary = x => { };
      OnPing = x => SendPong(x);
      OnPong = x => { };
      OnError = x => { };
      _initialize = initialize;
      _handlerFactory = handlerFactory;
      _parseRequest = parseRequest;
      _negotiateSubProtocol = negotiateSubProtocol;
    }

    public ISocket Socket { get; set; }

    private readonly Action<IWebSocketConnection> _initialize;
    private readonly Func<WebSocketHttpRequest, IHandler> _handlerFactory;
    private readonly Func<IEnumerable<string>, string> _negotiateSubProtocol;
    readonly Func<byte[], WebSocketHttpRequest> _parseRequest;

    public IHandler Handler { get; set; }

    /// <summary>Asked about the request before any handler sees it; false answers 403 and closes. Null admits every request.</summary>
    public Func<WebSocketHttpRequest, bool> Admit { get; set; }

    private const string RefusedResponse = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

    private bool _closing;
    private bool _closed;
    private long _bytesReceived;
    private long _framesReceived;
    private const int ReadSize = 1024 * 4;

    public Action OnOpen { get; set; }

    public Action OnClose { get; set; }

    public Action<string> OnMessage { get; set; }

    public Action<byte[]> OnBinary { get; set; }

    public Action<byte[]> OnPing { get; set; }

    public Action<byte[]> OnPong { get; set; }

    public Action<Exception> OnError { get; set; }

    public IWebSocketConnectionInfo ConnectionInfo { get; private set; }

    public bool IsAvailable {
      get { return !_closing && !_closed && Socket.Connected; }
    }

    public Task Send(string message)
    {
      return Send(message, Handler.FrameText);
    }

    public Task Send(byte[] message)
    {
        return Send(message, Handler.FrameBinary);
    }

    public Task SendPing(byte[] message)
    {
        return Send(message, Handler.FramePing);
    }

    public Task SendPong(byte[] message)
    {
        return Send(message, Handler.FramePong);
    }

    private Task Send<T>(T message, Func<T, byte[]> createFrame)
    {
      if (Handler == null)
        throw new InvalidOperationException("Cannot send before handshake");

      if (!IsAvailable)
      {
          const string errorMessage = "Data sent while closing or after close. Ignoring.";
          FleckLog.Warn(errorMessage);
          
          var taskForException = new TaskCompletionSource<object>();
          taskForException.SetException(new ConnectionNotAvailableException(errorMessage));
          return taskForException.Task;
      }

      var bytes = createFrame(message);
      return SendBytes(bytes);
    }

    public void StartReceiving()
    {
      var data = new List<byte>(ReadSize);
      var buffer = new byte[ReadSize];
      Read(data, buffer);
    }

    public void Close()
    {
      Close(WebSocketStatusCodes.NormalClosure);
    }

    public void Close(int code)
    {
      if (!IsAvailable)
        return;

      _closing = true;

      if (Handler == null) {
        CloseSocket();
        return;
      }

      var bytes = Handler.FrameClose(code);
      if (bytes.Length == 0)
        CloseSocket();
      else
        SendBytes(bytes, CloseSocket);
    }

    /// <summary>Drops the connection at once without a close frame, for a peer whose pending write never completes and so would hold a close frame behind it.</summary>
    public void Abort()
    {
      if (_closed)
        return;

      CloseSocket();
    }

    public bool HasSendRoom {
      get { var wrapper = Socket as SocketWrapper; return wrapper != null && wrapper.HasSendRoom; }
    }

    /// <summary>Counts one complete frame read from the peer, for the line that reports how the connection ended.</summary>
    public void NoteFrameReceived()
    {
      _framesReceived++;
    }

    /// <summary>Answers a close frame from the peer, logging the code and reason it carried.</summary>
    public void CloseFromPeer(int? code, string reason)
    {
      LogPeerClosed("close-frame", "code " + (code.HasValue ? code.Value.ToString() : "none") + ", reason \"" + (reason ?? "") + "\"");
      Close();
    }

    /// <summary>
    /// Logs a connection that the peer ended, as seen from the read side. The
    /// first three words stay fixed per path, so the plugin's log limiter keys
    /// each path separately.
    /// </summary>
    private void LogPeerClosed(string path, string detail)
    {
      var id = ConnectionInfo == null ? "(before handshake)" : ConnectionInfo.Id.ToString("N");
      FleckLog.Info("peer closed: " + path + " on connection " + id
        + (detail == null ? "" : " (" + detail + ")")
        + " after " + _bytesReceived + " bytes, " + _framesReceived + " frames received");
    }

    public void CreateHandler(IEnumerable<byte> data)
    {
      var request = _parseRequest(data.ToArray());
      if (request == null)
        return;
      if (Admit != null && !Admit(request)) {
        _closing = true;
        SendBytes(System.Text.Encoding.ASCII.GetBytes(RefusedResponse), CloseSocket);
        return;
      }
      Handler = _handlerFactory(request);
      if (Handler == null)
        return;
      var subProtocol = _negotiateSubProtocol(request.SubProtocols);
      ConnectionInfo = WebSocketConnectionInfo.Create(request, Socket.RemoteIpAddress, Socket.RemotePort, subProtocol);

      _initialize(this);

      var handshake = Handler.CreateHandshake(subProtocol);
      SendBytes(handshake, OnOpen);
    }

    private void Read(List<byte> data, byte[] buffer)
    {
      if (!IsAvailable)
        return;

      Socket.Receive(buffer, r =>
      {
        if (r <= 0) {
          LogPeerClosed("eof", "0 bytes read");
          CloseSocket();
          return;
        }
        _bytesReceived += r;
        FleckLog.Debug(r + " bytes read");
        var readBytes = buffer.Take(r);
        if (Handler != null) {
          Handler.Receive(readBytes);
        } else {
          data.AddRange(readBytes);
          CreateHandler(data);
        }

        Read(data, buffer);
      },
      HandleReadError);
    }

    private void HandleReadError(Exception e)
    {
      if (e is AggregateException) {
        var agg = e as AggregateException;
        HandleReadError(agg.InnerException);
        return;
      }

      if (e is ObjectDisposedException) {
        FleckLog.Debug("Swallowing ObjectDisposedException", e);
        return;
      }

      OnError(e);
            
      if (e is WebSocketException) {
        LogPeerClosed("ws-error", "status " + ((WebSocketException)e).StatusCode + ": " + e.Message);
        Close(((WebSocketException)e).StatusCode);
      } else if (e is SubProtocolNegotiationFailureException) {
        FleckLog.Debug(e.Message);
        Close(WebSocketStatusCodes.ProtocolError);
      } else if (e is IOException) {
        LogPeerClosed("io-error", e.Message);
        Close(WebSocketStatusCodes.AbnormalClosure);
      } else {
        FleckLog.Error("Application Error", e);
        Close(WebSocketStatusCodes.InternalServerError);
      }
    }

    private Task SendBytes(byte[] bytes, Action callback = null)
    {
      return Socket.Send(bytes, () =>
      {
        FleckLog.Debug("Sent " + bytes.Length + " bytes");
        if (callback != null)
          callback();
      },
                        e =>
      {
        if (e is IOException)
          FleckLog.Debug("Failed to send. Disconnecting.", e);
        else
          FleckLog.Info("Failed to send. Disconnecting.", e);
        CloseSocket();
      });
    }

    private void CloseSocket()
    {
      _closing = true;
      OnClose();
      _closed = true;
      Socket.Close();
      Socket.Dispose();
      _closing = false;
    }

  }
}
