using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// Which target a craft has, through the order the game does things in when a
    /// craft is flown again: it copies the saved target onto the craft, clears the
    /// target it holds, waits out its physics hold, then sets the saved target
    /// and drops its copy.
    /// </summary>
    [Collection(Comms.CommsCoreUplinkStatics.Name)]
    public class CraftTargetTests
    {
        private readonly List<ITargetable> _world = new List<ITargetable>();

        private Vessel Craft(bool loaded = true)
        {
            var craft = UnityStandIns.Craft(Guid.NewGuid());
            craft.loaded = loaded;
            craft.orbitDriver = UnityStandIns.Alive<OrbitDriver>();
            craft.protoVessel = SavedWith(new ProtoTargetInfo());
            _world.Add(craft);
            return craft;
        }

        private static ProtoVessel SavedWith(ProtoTargetInfo target)
        {
            var saved = (ProtoVessel)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(ProtoVessel));
            saved.targetInfo = target;
            return saved;
        }

        private static ProtoTargetInfo Named(Vessel target) =>
            new ProtoTargetInfo { targetType = ProtoTargetInfo.Type.Vessel, vesselId = target.id };

        /// <summary>The game's own lookup: the vessel of that id among those in the world.</summary>
        private ITargetable? Find(ProtoTargetInfo saved) =>
            saved.targetType == ProtoTargetInfo.Type.Vessel
                ? _world.OfType<Vessel>().FirstOrDefault(v => v.id == saved.vesselId)
                : null;

        [Fact]
        public void ASavedTargetIsTheCraftsWhileTheGameHasStillToSetIt()
        {
            var craft = Craft();
            var lab = Craft(loaded: false);
            craft.pTI = Named(lab);

            Assert.Same(lab, CraftTarget.OfFlown(null, craft, Find));
        }

        [Fact]
        public void OnceSetATargetTheOperatorClearsIsGoneAtOnce()
        {
            var craft = Craft();
            var lab = Craft(loaded: false);
            craft.protoVessel = SavedWith(Named(lab));

            Assert.Same(lab, CraftTarget.OfFlown(lab, craft, Find));
            Assert.Null(CraftTarget.OfFlown(null, craft, Find));
        }

        /* The game holds on to the same record and looks its target up again when the hold ends. */
        [Fact]
        public void ATargetClearedDuringTheHoldIsGoneAtOnceAndStaysGone()
        {
            var craft = Craft();
            var saved = Named(Craft(loaded: false));
            craft.pTI = saved;

            ITargetable? held = null;
            CraftTarget.Choose(null, craft, chosen => held = chosen);

            Assert.Null(CraftTarget.OfFlown(held, craft, Find));
            Assert.Null(Find(saved));
        }

        [Fact]
        public void ATargetChosenDuringTheHoldIsTheOneTheGamePutsBack()
        {
            var craft = Craft();
            var saved = Named(Craft(loaded: false));
            craft.pTI = saved;
            var tug = Craft(loaded: false);

            ITargetable? held = null;
            CraftTarget.Choose(tug, craft, chosen => held = chosen);

            Assert.Same(tug, CraftTarget.OfFlown(held, craft, Find));
            Assert.Same(tug, Find(saved));
        }

        [Fact]
        public void ATargetSetDuringTheHoldIsTheCrafts()
        {
            var craft = Craft();
            var lab = Craft(loaded: false);
            var station = Craft(loaded: false);
            craft.pTI = Named(lab);

            Assert.Same(station, CraftTarget.OfFlown(station, craft, Find));
        }

        [Fact]
        public void ACraftSavedWithNoTargetHasNone()
        {
            var craft = Craft();
            craft.pTI = new ProtoTargetInfo();

            Assert.Null(CraftTarget.OfFlown(null, craft, Find));
            Assert.Null(CraftTarget.OfFlown(null, Craft(), Find));
            Assert.Null(CraftTarget.OfFlown(null, null, Find));
        }

        [Fact]
        public void ASavedTargetThatNoLongerExistsIsNoTarget()
        {
            var craft = Craft();
            var lab = Craft(loaded: false);
            craft.pTI = Named(lab);
            _world.Remove(lab);

            Assert.Null(CraftTarget.OfFlown(null, craft, Find));
        }

        [Fact]
        public void TheObjectTheGameDestroyedWithTheSceneGivesWayToTheSavedTarget()
        {
            var craft = Craft();
            var fromTheLastScene = Craft();
            UnityStandIns.Destroy(fromTheLastScene);
            var lab = Craft(loaded: false);
            craft.pTI = Named(lab);

            Assert.Same(lab, CraftTarget.OfFlown(fromTheLastScene, craft, Find));
        }

        /* The game waits on the target's orbit line, and a target with no orbit driver is one it never sets. */
        [Fact]
        public void ASavedTargetTheGameCannotSetIsNoTarget()
        {
            var craft = Craft();
            var lab = Craft(loaded: false);
            lab.orbitDriver = null;
            craft.pTI = Named(lab);

            Assert.Null(CraftTarget.OfFlown(null, craft, Find));
        }

        [Fact]
        public void ACraftOnRailsHasTheTargetItWasSavedWith()
        {
            var craft = Craft(loaded: false);
            var lab = Craft(loaded: false);
            craft.protoVessel = SavedWith(Named(lab));

            Assert.Same(lab, CraftTarget.OfAnother(craft, Find));
            _world.Remove(lab);
            Assert.Null(CraftTarget.OfAnother(craft, Find));
            Assert.Null(CraftTarget.OfAnother(Craft(loaded: false), Find));
        }

        [Fact]
        public void ALoadedCraftHasItsOwnTargetAndNotTheOneItWasSavedWith()
        {
            var craft = Craft();
            var lab = Craft(loaded: false);
            craft.protoVessel = SavedWith(Named(lab));
            Assert.Null(CraftTarget.OfAnother(craft, Find));

            craft.targetObject = lab;
            Assert.Same(lab, CraftTarget.OfAnother(craft, Find));

            lab.state = Vessel.State.DEAD;
            Assert.Null(CraftTarget.OfAnother(craft, Find));
        }
    }
}
