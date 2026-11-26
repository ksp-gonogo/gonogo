using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.Modes;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// An Uplink that is refused takes its modes with it, so a mode whose
    /// source never loaded cannot win the election and hold every screen off Live.
    /// </summary>
    public class RefusedUplinkModeTests
    {
        [Fact]
        public void AnUplinkWhoseRegisterThrows_LeavesNoModeDeclared()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(new ModeUplink(throwOnRegister: true, AlwaysMode("dead-always")));
            engine.Start();
            try
            {
                Assert.False(engine.AvailabilityOf(ModeUplink.Id).IsAvailable);
                var board = engine.ModeBoardForTests;
                Assert.DoesNotContain(board.Listing().Modes, m => m.Declaration.Id == "dead-always");
                Assert.Equal(ModeBoard.LiveId, board.State().Mode);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void AnUplinkRefusedOnItsSecondMode_LeavesItsFirstUndeclared()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            var unreadable = new ModeDeclaration { Id = "broken", Activation = "sometimes" };
            engine.RegisterUplink(new ModeUplink(throwOnRegister: false, AlwaysMode("first"), unreadable));
            engine.Start();
            try
            {
                Assert.False(engine.AvailabilityOf(ModeUplink.Id).IsAvailable);
                var board = engine.ModeBoardForTests;
                Assert.DoesNotContain(board.Listing().Modes, m => m.Declaration.Id == "first");
                Assert.Equal(ModeBoard.LiveId, board.State().Mode);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void UndeclaringAnOwner_KeepsEveryOtherOwnersModes()
        {
            var board = new ModeBoard(() => 0);
            Assert.Null(board.Declare(AlwaysMode("mine"), "one"));
            Assert.Null(board.Declare(AlwaysMode("theirs"), "two"));

            Assert.True(board.Undeclare("one"));
            Assert.False(board.Undeclare("one"));

            var ids = board.Listing().Modes.Select(m => m.Declaration.Id).ToList();
            Assert.DoesNotContain("mine", ids);
            Assert.Contains("theirs", ids);
            Assert.Contains(ModeBoard.LiveId, ids);
            Assert.Equal("theirs", board.State().Mode);
        }

        private static ModeDeclaration AlwaysMode(string id) =>
            new ModeDeclaration { Id = id, Activation = ModeBoard.ActivationAlways };

        private sealed class ModeUplink : ISitrepUplink
        {
            public const string Id = "mode-owner";

            private readonly bool _throwOnRegister;

            public ModeUplink(bool throwOnRegister, params ModeDeclaration[] modes)
            {
                _throwOnRegister = throwOnRegister;
                Manifest = new UplinkManifest
                {
                    Id = Id,
                    Version = "0.1.0",
                    Channels = new List<ChannelDeclaration>(),
                    Modes = modes,
                };
            }

            public UplinkManifest Manifest { get; }

            public void Register(IUplinkHost host)
            {
                if (_throwOnRegister)
                {
                    throw new InvalidOperationException("the mod this Uplink reads is missing");
                }
            }

            public UplinkHealth Health() => UplinkHealth.Healthy;
        }
    }
}
