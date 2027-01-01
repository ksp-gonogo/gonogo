using Gonogo.KSP.ObjectiveDelay;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests.ObjectiveDelay
{
    public class ObjectiveDelayHealthTests
    {
        [Fact]
        public void WithoutContractConfiguratorTheLineIsHealthy()
        {
            Assert.Equal(UplinkHealthState.Healthy, ObjectiveDelayHealth.Of(false, false, ObjectiveHooksMissing.None).State);
        }

        [Fact]
        public void ContractConfiguratorWithNoUplinkHoldingItsObjectivesIsDegraded()
        {
            var health = ObjectiveDelayHealth.Of(contractConfiguratorLoaded: true, contractConfiguratorBound: false, missing: ObjectiveHooksMissing.None);

            Assert.Equal(UplinkHealthState.Degraded, health.State);
            Assert.Contains("Contract Configurator", health.Detail);
        }

        [Fact]
        public void ContractConfiguratorWithAnUplinkHoldingItsObjectivesIsHealthy()
        {
            Assert.Equal(UplinkHealthState.Healthy, ObjectiveDelayHealth.Of(true, true, ObjectiveHooksMissing.None).State);
        }

        [Theory]
        [InlineData(ObjectiveHooksMissing.StateChanges, "Contract objectives and their rewards reach the home command without signal delay. See KSP.log.")]
        [InlineData(ObjectiveHooksMissing.ContractFailure, "A contract failed by the loss of a craft or crew reaches the home command without signal delay. See KSP.log.")]
        [InlineData(ObjectiveHooksMissing.Deadline, "Objectives of contracts with a deadline reach the home command without signal delay. See KSP.log.")]
        [InlineData(ObjectiveHooksMissing.ContractFailure | ObjectiveHooksMissing.Deadline, "A contract failed by the loss of a craft or crew reaches the home command without signal delay. Objectives of contracts with a deadline reach the home command without signal delay. See KSP.log.")]
        [InlineData(ObjectiveHooksMissing.StateChanges | ObjectiveHooksMissing.Deadline, "Contract objectives and their rewards reach the home command without signal delay. See KSP.log.")]
        public void AMissingHookSaysWhatArrivesEarly(ObjectiveHooksMissing missing, string detail)
        {
            var health = ObjectiveDelayHealth.Of(false, false, missing);

            Assert.Equal(UplinkHealthState.Degraded, health.State);
            Assert.Equal(detail, health.Detail);
        }

        /// <summary>With the deadline hold missing, a contract could expire while a held completion was still on its way.</summary>
        [Theory]
        [InlineData(ObjectiveHooksMissing.None, 500.0, true)]
        [InlineData(ObjectiveHooksMissing.Deadline, 500.0, false)]
        [InlineData(ObjectiveHooksMissing.Deadline, 0.0, true)]
        [InlineData(ObjectiveHooksMissing.ContractFailure, 500.0, true)]
        public void AContractWithADeadlineIsHeldOnlyWhileItsDeadlineCanBeHeld(ObjectiveHooksMissing missing, double dateDeadline, bool held) =>
            Assert.Equal(held, ObjectiveDelayHealth.MayHold(missing, dateDeadline));

        [Fact]
        public void TheOwnerIdTheHealthCheckReadsIsTheOneTheSeamPublishes()
        {
            Assert.Equal("contractConfigurator", ObjectiveDelayCapability.ContractConfiguratorOwner);
            Assert.Equal("ContractConfigurator", ObjectiveDelayHealth.ContractConfiguratorAssembly);
        }
    }
}
