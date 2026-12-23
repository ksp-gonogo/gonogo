using System;
using Gonogo.KSP.Tests.CurrencyDelay;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// A centre replaces a gone craft's record with the craft that now has its
    /// persistent id only if the look hands the ids over.
    ///
    /// <para>The look needs a live scene, so the guard reads its source.</para>
    /// </summary>
    public class ContactLookReadsPersistentIdsTests
    {
        [Fact]
        public void TheLookHandsOverEachListedVesselsPersistentId()
        {
            var source = CurrencyDelaySourceText.ReadRelative("ContactPlanUplink.cs");

            Assert.Contains("persistentIds[guid] = vessel.persistentId;", source, StringComparison.Ordinal);
            Assert.Contains("PersistentIds = stands ? persistentIds : null,", source, StringComparison.Ordinal);
        }
    }
}
