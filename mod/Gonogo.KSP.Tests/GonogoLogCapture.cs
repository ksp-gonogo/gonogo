using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// Every test class that sets <c>GonogoLog.Capture</c>, a process static.
    /// xunit runs classes in parallel, so a class that clears it in its own
    /// teardown would otherwise take the lines another class is asserting on.
    /// </summary>
    [CollectionDefinition(Name)]
    public sealed class GonogoLogCapture
    {
        public const string Name = "GonogoLog.Capture";
    }
}
