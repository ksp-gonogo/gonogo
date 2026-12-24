using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class ConnectivitySettlesTests
    {
        private static readonly Guid First = Guid.NewGuid();
        private static readonly Guid Second = Guid.NewGuid();

        [Fact]
        public void ReadingOneCraftBetweenAnotherDoesNotStartItsWaitAgain()
        {
            var settles = new ConnectivitySettles();
            var first = new object();
            var second = new object();

            Assert.True(settles.For(First).IsUnknown(first, 100.0, connected: false));
            Assert.True(settles.For(Second).IsUnknown(second, 100.0, connected: false));
            Assert.False(settles.For(First).IsUnknown(first, 130.0, connected: false));
            Assert.False(settles.For(Second).IsUnknown(second, 130.0, connected: false));
        }

        [Fact]
        public void ACraftLoadedAgainUnderTheSameIdWaitsAgain()
        {
            var settles = new ConnectivitySettles();
            Assert.False(settles.For(First).IsUnknown(new object(), 500.0, connected: true));

            Assert.True(settles.For(First).IsUnknown(new object(), 100.0, connected: false));
        }

        [Fact]
        public void ACraftThatHasLeftTheGameIsForgotten()
        {
            var settles = new ConnectivitySettles();
            var gone = settles.For(First);
            var kept = settles.For(Second);

            settles.KeepOnly(new HashSet<Guid> { Second });

            Assert.NotSame(gone, settles.For(First));
            Assert.Same(kept, settles.For(Second));
        }

        [Fact]
        public void ASettleDoesNotKeepItsCraftAlive()
        {
            var settles = new ConnectivitySettles();
            var craft = ReadAndLetGo(settles);

            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();

            Assert.False(craft.IsAlive);
            GC.KeepAlive(settles);
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static WeakReference ReadAndLetGo(ConnectivitySettles settles)
        {
            var craft = new object();
            settles.For(First).IsUnknown(craft, 100.0, connected: false);
            return new WeakReference(craft);
        }
    }
}
